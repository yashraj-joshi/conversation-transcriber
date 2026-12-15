"""S3-event Lambda: audio/<folder>/manifest.json -> OpenRouter -> transcripts/YYYY-MM/<name>.txt, plus
sentence times in timings/ and the joined recording.wav (spec 005).

Idempotent: a recording whose status is `done` is skipped. Each part's text is cached under work/ so a
Retry never re-bills a part that already succeeded (spec 002 FR-010).
"""

from __future__ import annotations

import base64
import json
import logging
import os
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable

import core
import timing
import wav
from openrouter_client import OpenRouterClient, OpenRouterError

log = logging.getLogger()
log.setLevel(logging.INFO)


@dataclass
class Config:
    bucket: str
    model_param: str
    api_key_param: str
    vocabulary_key: str
    data_collection: str = "deny"
    parallelism: int = 4
    diarize: bool = False
    summary_model_param: str = ""

    @classmethod
    def from_env(cls) -> "Config":
        return cls(
            bucket=os.environ["DATA_BUCKET"],
            model_param=os.environ["MODEL_PARAM"],
            api_key_param=os.environ["API_KEY_PARAM"],
            vocabulary_key=os.environ.get("VOCABULARY_KEY", "config/vocabulary.txt"),
            data_collection=os.environ.get("DATA_COLLECTION", "deny"),
            parallelism=max(1, int(os.environ.get("TRANSCRIBE_PARALLELISM", "4"))),
            diarize=os.environ.get("DIARIZE", "false").strip().lower() in ("1", "true", "yes"),
            summary_model_param=os.environ.get("SUMMARY_MODEL_PARAM", ""),
        )


@dataclass
class Deps:
    s3: Any
    ssm: Any
    client_factory: Callable[[str], Any]
    config: Config
    now: Callable[[], datetime] = lambda: datetime.now(timezone.utc)


_api_key_cache: dict = {}
_no_keyterms_field: set = set()  # models whose provider rejects OpenRouter `keyterms`


def _error_code(exc) -> str:
    return str(getattr(exc, "response", {}).get("Error", {}).get("Code", ""))


def _is_missing(exc) -> bool:
    return _error_code(exc) in ("NoSuchKey", "404", "NotFound")


def get_json(s3, bucket, key):
    try:
        obj = s3.get_object(Bucket=bucket, Key=key)
    except Exception as exc:  # botocore ClientError (duck-typed so tests need no boto3)
        if _is_missing(exc):
            return None
        raise
    return json.loads(obj["Body"].read().decode("utf-8"))


def put_json(s3, bucket, key, data):
    s3.put_object(Bucket=bucket, Key=key, Body=json.dumps(data).encode("utf-8"),
                  ContentType="application/json")


def write_status(deps: Deps, rid: str, state: str, **extra):
    status = {"recordingId": rid, "state": state, "updatedAt": core.iso_now(deps.now())}
    status.update({k: v for k, v in extra.items() if v is not None})
    put_json(deps.s3, deps.config.bucket, core.status_key(rid), status)


def load_model(deps: Deps) -> str:
    value = deps.ssm.get_parameter(Name=deps.config.model_param)["Parameter"]["Value"].strip()
    if not value:
        raise core.ValidationError("transcription model parameter is empty")
    return value


API_KEY_TTL_SECONDS = 600


def load_api_key(deps: Deps) -> str:
    """Read the key from SSM, cached per container for 10 minutes so a rotated key is picked up."""
    name = deps.config.api_key_param
    cached = _api_key_cache.get(name)
    now = time.monotonic()
    if cached and now - cached[1] < API_KEY_TTL_SECONDS:
        return cached[0]
    value = deps.ssm.get_parameter(Name=name, WithDecryption=True)["Parameter"]["Value"].strip()
    if not value or value == "REPLACE_ME":
        raise OpenRouterError(401, "the stored key is still the placeholder value")
    _api_key_cache[name] = (value, now)
    return value


def load_vocabulary(deps: Deps):
    try:
        obj = deps.s3.get_object(Bucket=deps.config.bucket, Key=deps.config.vocabulary_key)
    except Exception as exc:
        if _is_missing(exc):
            log.info("no vocabulary file at %s", deps.config.vocabulary_key)
            return []
        raise
    terms, skipped = core.parse_vocabulary(obj["Body"].read().decode("utf-8", "replace"))
    for term, reason in skipped:
        log.warning("vocabulary term skipped (%s): %s", reason, term[:120])
    return terms


def transcribe_part(deps: Deps, client, folder: str, part: dict, model: str, keyterms) -> dict:
    cache_key = core.work_key(folder, part["index"])
    cached = get_json(deps.s3, deps.config.bucket, cache_key)
    if (cached and "text" in cached and cached.get("model") == model
            and cached.get("diarizeRequested", False) == deps.config.diarize):
        log.info("part %s: using cached result", part["index"])
        return cached
    record = request_part(deps, client, part, model, keyterms)
    put_json(deps.s3, deps.config.bucket, cache_key, record)
    return record


def request_part(deps: Deps, client, part: dict, model: str, keyterms) -> dict:
    """Transcribe one part. Optional features the provider rejects are dropped, never the transcript."""
    audio = deps.s3.get_object(Bucket=deps.config.bucket, Key=part["key"])["Body"].read()
    if not audio or len(audio) > core.MAX_PART_BYTES:
        raise core.ValidationError(f"part {part['index']} has invalid size {len(audio)}")
    fmt = part["key"].rsplit(".", 1)[1]
    audio_b64 = base64.b64encode(audio).decode("ascii")

    vocab_applied = bool(keyterms)
    via_phrase_list = bool(keyterms) and model in _no_keyterms_field
    diarized = deps.config.diarize
    payload = core.build_transcription_request(model, audio_b64, fmt, keyterms, deps.config.data_collection,
                                               diarize=diarized, keyterms_field=not via_phrase_list,
                                               word_times=True)
    try:
        try:
            result = client.transcribe(payload)
        except OpenRouterError as exc:
            if exc.status == 400 and "keyterms" in payload and core.rejects_keyterms_field(exc.message):
                # e.g. MAI-Transcribe 2 on Azure: send the vocabulary as Azure's phraseList only.
                log.info("model %s does not accept `keyterms`; using the provider phrase list", model)
                _no_keyterms_field.add(model)
                via_phrase_list = True
                payload = core.drop_keyterms_field(payload)
                result = client.transcribe(payload)
            else:
                raise
    except OpenRouterError as exc:
        if exc.status != 400:
            raise
        # A 400 may be caused by an optional feature. Drop them one at a time so a transcript is never
        # lost because of the vocabulary (FR-006), speaker labels (FR-015) or word times (005 FR-013).
        last = exc
        result = None
        features = ["vocabulary", "speakers", "word times"]
        if core.rejects_word_times(exc.message):  # the model says what it can't do: keep the vocabulary
            features = ["word times", "vocabulary", "speakers"]
        for feature in features:
            if feature == "vocabulary" and vocab_applied:
                payload = core.drop_vocabulary(payload)
                vocab_applied = False
                via_phrase_list = False
            elif feature == "speakers" and diarized:
                payload = core.drop_diarization(payload)
                diarized = False
            elif feature == "word times" and core.asks_word_times(payload):
                payload = core.drop_word_times(payload)
            else:
                continue
            log.warning("part %s: rejected (%s); retrying without %s", part["index"], last.message[:200], feature)
            try:
                result = client.transcribe(payload)
                break
            except OpenRouterError as again:
                if again.status != 400:
                    raise
                last = again
        if result is None:
            raise last

    usage = result.get("usage") or {}
    segments = core.compact_segments(result.get("segments")) if diarized else []
    return {
        "index": part["index"],
        "model": model,
        "text": result.get("text") or "",
        "segments": segments,
        "timed": core.asks_word_times(payload),
        "words": core.compact_words(result.get("words")),
        "speakersLabelled": any(seg.get("speaker") for seg in segments),
        "diarizeRequested": deps.config.diarize,
        "cost": usage.get("cost"),
        "seconds": usage.get("seconds"),
        "vocabularyApplied": vocab_applied,
        "vocabularyVia": "phraseList" if (vocab_applied and via_phrase_list) else ("keyterms" if vocab_applied else None),
    }


# --- Audio pieces: lengths and the joined file (spec 005; research R3, R4) ---------------------------

def measure_pieces(deps: Deps, parts: list) -> list:
    """Audio bytes of each part; None if it is missing or not a WAV written by the app."""
    def measure(part):
        try:
            obj = deps.s3.get_object(Bucket=deps.config.bucket, Key=part["key"], Range=f"bytes=0-{wav.HEADER_BYTES - 1}")
            return wav.data_bytes(obj["Body"].read(), int(obj["ContentRange"].rsplit("/", 1)[1]))
        except Exception as exc:  # noqa: BLE001 - lengths are only needed for playback
            log.warning("could not measure %s: %s", part["key"], type(exc).__name__)
            return None

    with ThreadPoolExecutor(max_workers=8) as pool:
        return list(pool.map(measure, parts))


def piece_seconds(sizes: list) -> list:
    return [core.PART_SECONDS if size is None else size / wav.BYTES_PER_SECOND for size in sizes]


def join_audio(deps: Deps, folder: str, parts: list, sizes: list) -> None:
    """Write recording.wav from the parts. Missing parts become silence of a full part's length."""
    silence = core.PART_SECONDS * wav.BYTES_PER_SECOND
    segments = [(p["key"], size) if size else (None, silence) for p, size in zip(parts, sizes)]
    if not any(key for key, _ in segments):
        raise core.ValidationError("no playable audio parts")
    bucket, key = deps.config.bucket, core.joined_audio_key(folder)
    steps = wav.join_plan(segments)

    def assemble(number, step):
        chunks = [wav.header(sum(size for _, size in segments))] if number == 1 else []
        for source, size in step[1]:
            chunks.append(bytes(size) if source is None else deps.s3.get_object(
                Bucket=bucket, Key=source, Range=f"bytes={wav.HEADER_BYTES}-{wav.HEADER_BYTES + size - 1}")["Body"].read())
        return b"".join(chunks)

    if len(steps) == 1:
        deps.s3.put_object(Bucket=bucket, Key=key, Body=assemble(1, steps[0]), ContentType="audio/wav")
        return
    upload = deps.s3.create_multipart_upload(Bucket=bucket, Key=key, ContentType="audio/wav")["UploadId"]
    try:
        done = []
        for number, step in enumerate(steps, 1):
            target = {"Bucket": bucket, "Key": key, "UploadId": upload, "PartNumber": number}
            if step[0] == "copy":
                source, size = step[1]
                etag = deps.s3.upload_part_copy(
                    CopySource={"Bucket": bucket, "Key": source},
                    CopySourceRange=f"bytes={wav.HEADER_BYTES}-{wav.HEADER_BYTES + size - 1}", **target,
                )["CopyPartResult"]["ETag"]
            else:
                etag = deps.s3.upload_part(Body=assemble(number, step), **target)["ETag"]
            done.append({"PartNumber": number, "ETag": etag})
        deps.s3.complete_multipart_upload(Bucket=bucket, Key=key, UploadId=upload, MultipartUpload={"Parts": done})
    except Exception:
        deps.s3.abort_multipart_upload(Bucket=bucket, Key=key, UploadId=upload)
        raise


def write_timing(deps: Deps, transcript: str, rid: str, body: str, results: list, texts: list, sizes: list,
                 audio_stored_at) -> dict:
    seconds = piece_seconds(sizes)
    starts = timing.part_offsets(seconds)
    sentences = []
    if core.has_speech(body):
        sentences = timing.build_sentences(
            body, timing.build_groups(body, texts, [r.get("words") for r in results], seconds))
    gaps = [[round(at, 2), round(at + s, 2)] for at, s, size in zip(starts, seconds, sizes) if size is None]
    doc = timing.timing_document(rid, body, sentences, sum(seconds), gaps, audio_stored_at)
    put_json(deps.s3, deps.config.bucket, core.timing_key(transcript), doc)
    return doc


def add_playback(deps: Deps, folder: str, transcript: str, rid: str, meta: dict, body: str, results: list,
                 texts: list, sizes: list) -> None:
    """Joined audio and sentence times for a new transcript. Never raises: the transcript matters more, and
    scripts/upgrade-recordings.sh can add whatever is missing later."""
    stored_at = None
    try:
        join_audio(deps, folder, meta["parts"], sizes)
        stored_at = core.iso_now(deps.now())
    except Exception as exc:  # noqa: BLE001
        log.warning("recording %s: joining audio failed: %s", rid, str(exc)[:300])
    try:
        write_timing(deps, transcript, rid, body, results, texts, sizes, stored_at)
    except Exception as exc:  # noqa: BLE001
        log.warning("recording %s: sentence times failed: %s", rid, str(exc)[:300])


def summarize(deps: Deps, client, body: str):
    """AI title + summary (spec 004). Returns (title, summary, cost) or None; never raises."""
    if not deps.config.summary_model_param or not core.has_speech(body):
        return None
    try:
        model = deps.ssm.get_parameter(Name=deps.config.summary_model_param)["Parameter"]["Value"].strip()
        if not model or model.lower() in ("none", "off"):
            return None
        data = client.chat(core.build_summary_request(model, body, deps.config.data_collection))
        return core.parse_summary_response(data)
    except Exception as exc:  # noqa: BLE001 - FR-007: a title failure never fails the transcript
        log.warning("title/summary failed: %s", str(exc)[:300])
        return None


def add_summary(text: str, result, cost):
    """Write AI title/summary into the header and fold their cost into `Cost:`."""
    if not result:
        return text
    title, summary, extra = result
    fields = {core.AI_TITLE_FIELD: title, core.SUMMARY_FIELD: summary}
    if extra is not None:
        lines, body = core.split_transcript(text)
        total = (cost or 0) + extra
        lines = [f"Cost: US${total:.4f}" if l.startswith("Cost: ") else l for l in lines]
        if not any(l.startswith("Cost: ") for l in lines):
            lines.insert(len(lines) - 1 if lines and lines[-1].startswith("Recording ID: ") else len(lines),
                         f"Cost: US${total:.4f}")
        text = "\n".join(lines) + "\n\n" + body
    return core.set_header_fields(text, fields)


def process_manifest(deps: Deps, key: str):
    folder = core.folder_from_manifest_key(key)
    rid = core.folder_recording_id(folder)
    status = get_json(deps.s3, deps.config.bucket, core.status_key(rid))
    if status and status.get("state") == "done":
        log.info("recording %s already done; skipping", rid)
        return status

    model = "(unknown)"
    try:
        meta = core.validate_manifest(get_json(deps.s3, deps.config.bucket, key))
        out_key = core.transcript_key(rid, meta["startedAt"], meta["tzOffsetMinutes"])
        if status is None and _stored_at(deps, out_key):
            # Status files expire before the audio does. Without this check, renaming an old recording's
            # folder would transcribe and bill it again (005 research R10).
            log.info("recording %s already has a transcript; skipping", rid)
            write_status(deps, rid, "done", transcriptKey=out_key)
            return {"state": "done", "transcriptKey": out_key}
        write_status(deps, rid, "transcribing")
        model = load_model(deps)
        client = deps.client_factory(load_api_key(deps))
        keyterms = load_vocabulary(deps)
        log.info("recording %s: %d parts, model=%s, keyterms=%d",
                 rid, len(meta["parts"]), model, len(keyterms))

        workers = min(deps.config.parallelism, len(meta["parts"]))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            results = list(pool.map(
                lambda p: transcribe_part(deps, client, folder, p, model, keyterms), meta["parts"]
            ))
        sizes = measure_pieces(deps, meta["parts"])
        starts = timing.part_offsets(piece_seconds(sizes))

        costs = [r["cost"] for r in results if isinstance(r.get("cost"), (int, float))]
        total_cost = sum(costs) if costs else None
        vocab = core.vocabulary_status(len(keyterms), [r["vocabularyApplied"] for r in results],
                                       any(r.get("vocabularyVia") == "phraseList" for r in results))
        speakers = core.speakers_status(deps.config.diarize, [r.get("speakersLabelled") for r in results])
        bodies = [core.part_body(r, at) for r, at in zip(results, starts)]
        text = core.render_transcript(meta, bodies, model, vocab, total_cost, speakers)
        text = add_summary(text, summarize(deps, client, core.split_transcript(text)[1]), total_cost)
        deps.s3.put_object(
            Bucket=deps.config.bucket, Key=out_key, Body=text.encode("utf-8"),
            ContentType="text/plain; charset=utf-8",
            Metadata={
                "recording-id": rid,
                "started-at": meta["startedAt"].isoformat(),
                "duration-seconds": str(int(meta["durationSeconds"])),
                "model": model[:200],
            },
        )
        # After the transcript, so that nothing here can cost the owner the text.
        add_playback(deps, folder, out_key, rid, meta, core.split_transcript(text)[1], results, bodies, sizes)
        write_status(deps, rid, "done", transcriptKey=out_key, model=model, cost=total_cost,
                     vocabulary=vocab)
        log.info("recording %s: wrote %s", rid, out_key)
        return {"state": "done", "transcriptKey": out_key}
    except OpenRouterError as exc:
        if exc.status == 401:
            _api_key_cache.clear()  # re-read the key on the next attempt
        message = core.error_message(exc.status, exc.message, model)
    except core.ValidationError as exc:
        message = f"Invalid recording: {exc}"
    except Exception as exc:  # noqa: BLE001 - report every failure as a status, never crash silently
        log.exception("recording %s failed", rid)
        message = f"Internal error: {type(exc).__name__}"
    log.error("recording %s failed: %s", rid, message)
    write_status(deps, rid, "failed", error=message, model=model)
    return {"state": "failed", "error": message}


def _default_deps() -> Deps:
    import boto3  # bundled in the Lambda runtime; imported lazily so tests need no AWS SDK

    return Deps(
        s3=boto3.client("s3"),
        ssm=boto3.client("ssm"),
        client_factory=lambda key: OpenRouterClient(key, app_title="Conversation Transcriber"),
        config=Config.from_env(),
    )


_deps = None


def retitle(deps: Deps, month: str, force: bool = False):
    """One-off backfill (spec 004 FR-009): add AI title/summary to a month's transcripts."""
    month = core.validate_month(month)
    client = deps.client_factory(load_api_key(deps))
    done, skipped, failed = [], [], []
    token = None
    while True:
        kwargs = {"Bucket": deps.config.bucket, "Prefix": f"transcripts/{month}/"}
        if token:
            kwargs["ContinuationToken"] = token
        page = deps.s3.list_objects_v2(**kwargs)
        for obj in page.get("Contents", []):
            key = obj["Key"]
            src = deps.s3.get_object(Bucket=deps.config.bucket, Key=key)
            text = src["Body"].read().decode("utf-8")
            fields = core.parse_header(text)
            if fields.get(core.AI_TITLE_FIELD) and not force:
                skipped.append(key)
                continue
            result = summarize(deps, client, core.split_transcript(text)[1])
            if not result:
                failed.append(key)
                continue
            cost_line = fields.get("Cost", "").replace("US$", "")
            cost = float(cost_line) if cost_line.replace(".", "", 1).isdigit() else None
            new = add_summary(text, result, cost)
            deps.s3.put_object(Bucket=deps.config.bucket, Key=key, Body=new.encode("utf-8"),
                               ContentType="text/plain; charset=utf-8", Metadata=src.get("Metadata") or {})
            done.append(key)
        if not page.get("IsTruncated"):
            break
        token = page.get("NextContinuationToken")
    log.info("retitle %s: %d updated, %d skipped, %d failed", month, len(done), len(skipped), len(failed))
    return {"updated": done, "skipped": skipped, "failed": failed}


def _stored_at(deps: Deps, key: str):
    """When an object was stored, or None if it doesn't exist."""
    try:
        return deps.s3.head_object(Bucket=deps.config.bucket, Key=key)["LastModified"]
    except Exception as exc:
        if _is_missing(exc):
            return None
        raise


def add_timings(deps: Deps, transcript: str) -> dict:
    """One-off upgrade of a recording made before 005 (FR-014): joined audio and sentence times. The transcript
    itself is never written. Paid results are cached per part, so running it again costs nothing."""
    out = {"state": "failed", "sentences": 0, "approximate": 0, "cost": 0.0, "error": None}
    bucket = deps.config.bucket
    try:
        core.validate_transcript_key(transcript)
        obj = deps.s3.get_object(Bucket=bucket, Key=transcript)
        rid = core.validate_recording_id((obj.get("Metadata") or {}).get("recording-id"))
        body = core.split_transcript(obj["Body"].read().decode("utf-8"))[1]
        folder = next((f for f in core.transcript_folders(transcript, rid)
                       if get_json(deps.s3, bucket, core.manifest_key(f))), None)
        if folder is None:
            return {**out, "state": "skipped", "error": "no audio"}
        audio_at = _stored_at(deps, core.joined_audio_key(folder))
        if audio_at and _stored_at(deps, core.timing_key(transcript)):
            return {**out, "state": "skipped"}
        meta = core.validate_manifest(get_json(deps.s3, bucket, core.manifest_key(folder)))
        sizes = measure_pieces(deps, meta["parts"])
        if not audio_at:
            join_audio(deps, folder, meta["parts"], sizes)
            audio_at = deps.now()
        model, client, keyterms = load_model(deps), None, load_vocabulary(deps)
        results = []
        for part, size in zip(meta["parts"], sizes):
            cache_key = core.work_key(folder, part["index"])
            record = get_json(deps.s3, bucket, cache_key) or {}
            if "timed" not in record and size:
                client = client or deps.client_factory(load_api_key(deps))
                fresh = request_part(deps, client, part, model, keyterms)
                out["cost"] += fresh.get("cost") or 0
                record = {**fresh, **record, "timed": fresh["timed"], "words": fresh["words"]}  # keep the saved text
                put_json(deps.s3, bucket, cache_key, record)
            results.append(record)
        starts = timing.part_offsets(piece_seconds(sizes))
        texts = [core.part_body(r, at) for r, at in zip(results, starts)]
        doc = write_timing(deps, transcript, rid, body, results, texts, sizes, core.iso_now(audio_at))
        out.update(state="done", sentences=len(doc["sentences"]),
                   approximate=sum(1 for s in doc["sentences"] if s[4] & timing.APPROXIMATE))
    except OpenRouterError as exc:
        out["error"] = core.error_message(exc.status, exc.message, "(current model)")
    except Exception as exc:  # noqa: BLE001 - reported to the script
        log.exception("add-timings failed for %s", transcript)
        out["error"] = f"{type(exc).__name__}: {str(exc)[:300]}"
    return out


def handler(event, context, deps: Deps | None = None):
    global _deps
    if deps is None:
        _deps = _deps or _default_deps()
        deps = _deps
    if event.get("action") == "retitle":
        return retitle(deps, event.get("month"), bool(event.get("force")))
    if event.get("action") == "add-timings":
        return add_timings(deps, event.get("key"))
    results = []
    for record in event.get("Records", []):
        key = urllib.parse.unquote_plus(record["s3"]["object"]["key"])
        if key.endswith("/manifest.json"):
            results.append(process_manifest(deps, key))
    return {"results": results}
