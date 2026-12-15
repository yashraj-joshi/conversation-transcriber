import base64
import json
import unittest
from datetime import datetime, timezone

import fakes
from fakes import FakeS3, FakeSSM, FakeTranscriber
import core
import transcriber
import wav
from openrouter_client import OpenRouterError

RID = "3f2c9a1b-1234-4abc-8def-0123456789ab"
NOW = datetime(2026, 11, 11, 23, 0, 0, tzinfo=timezone.utc)
MODEL_PARAM, KEY_PARAM = "/ct/transcription-model", "/ct/openrouter-api-key"


def make_deps(s3, responder, model="microsoft/mai-transcribe-2", key="sk-or-1", parallelism=4, diarize=True):
    transcriber._api_key_cache.clear()
    transcriber._no_keyterms_field.clear()
    fake = FakeTranscriber(responder)
    keys_seen = []

    def factory(api_key):
        keys_seen.append(api_key)
        return fake

    deps = transcriber.Deps(
        s3=s3, ssm=FakeSSM({MODEL_PARAM: model, KEY_PARAM: key}), client_factory=factory,
        config=transcriber.Config(bucket="b", model_param=MODEL_PARAM, api_key_param=KEY_PARAM,
                                  vocabulary_key="config/vocabulary.txt", parallelism=parallelism,
                                  diarize=diarize),
        now=lambda: NOW,
    )
    return deps, fake, keys_seen


def seed(s3, part_count=3, vocabulary="FastAPI\npgvector\n"):
    parts = []
    for i in range(part_count):
        key = core.part_key(RID, i, "wav")
        s3.put_object(Bucket="b", Key=key, Body=f"RIFF-part-{i}".encode())
        parts.append({"index": i, "key": key, "contentType": "audio/wav"})
    if vocabulary is not None:
        s3.put_object(Bucket="b", Key="config/vocabulary.txt", Body=vocabulary.encode())
    req = core.validate_complete_request({"startedAt": "2026-11-11T22:30:05Z", "tzOffsetMinutes": -480,
                                          "durationSeconds": 900, "partCount": part_count}, NOW)
    s3.put_object(Bucket="b", Key=core.manifest_key(RID),
                  Body=json.dumps(core.build_manifest(RID, req, parts, "sub", NOW)).encode())


def part_index(payload):
    return int(base64.b64decode(payload["input_audio"]["data"]).decode().rsplit("-", 1)[1])


def ok(payload):
    return {"text": f"text {part_index(payload)}", "usage": {"cost": 0.001, "seconds": 300}}


def event():
    return {"Records": [{"s3": {"object": {"key": core.manifest_key(RID)}}}]}


TRANSCRIPT = "transcripts/2026-11/2026-11-11_14-30-05_3f2c9a1b.txt"


class TranscriberTests(unittest.TestCase):
    def status(self, s3):
        return json.loads(s3.objects[core.status_key(RID)])

    def test_happy_path(self):
        s3 = FakeS3()
        seed(s3)
        deps, fake, keys = make_deps(s3, ok)
        transcriber.handler(event(), None, deps)

        text = s3.objects[TRANSCRIPT].decode()
        self.assertIn("Model: microsoft/mai-transcribe-2\nVocabulary: 2 terms\n"
                      "Speakers: not returned by the model\nCost: US$0.0030", text)
        self.assertTrue(text.endswith("text 0\n\ntext 1\n\ntext 2\n"))  # spoken order despite parallelism
        self.assertEqual(self.status(s3)["state"], "done")
        self.assertEqual(self.status(s3)["transcriptKey"], TRANSCRIPT)
        self.assertEqual(keys, ["sk-or-1"])
        p = fake.payloads[0]
        self.assertEqual(p["model"], "microsoft/mai-transcribe-2")
        self.assertEqual(p["keyterms"], ["FastAPI", "pgvector"])
        self.assertEqual(p["input_audio"]["format"], "wav")
        self.assertEqual(p["provider"]["data_collection"], "deny")
        self.assertTrue(p["diarize"])
        self.assertEqual(s3.metadata[TRANSCRIPT]["model"], "microsoft/mai-transcribe-2")

    def test_speaker_labels_with_recording_offsets(self):
        s3 = FakeS3()
        seed(s3, part_count=2)

        def diarized(payload):
            i = part_index(payload)
            return {"text": "x", "segments": [
                {"id": 0, "start": 1.0, "end": 2.0, "text": f"Hello from part {i}.", "speaker": 1},
                {"id": 1, "start": 3.0, "end": 4.0, "text": "Reply.", "speaker": 2}]}

        deps, _, _ = make_deps(s3, diarized)
        transcriber.handler(event(), None, deps)
        text = s3.objects[TRANSCRIPT].decode()
        self.assertIn("Speakers: labelled per 5-minute section", text)
        self.assertIn("[00:00:01] Speaker 1: Hello from part 0.\n\n[00:00:03] Speaker 2: Reply.\n\n"
                      "[00:05:01] Speaker 1: Hello from part 1.", text)

    def test_speaker_labels_rejected_falls_back(self):
        s3 = FakeS3()
        seed(s3, part_count=1, vocabulary=None)

        def responder(payload):
            if payload.get("diarize"):
                raise OpenRouterError(400, "diarization not supported")
            return ok(payload)

        deps, fake, _ = make_deps(s3, responder)
        transcriber.handler(event(), None, deps)
        self.assertEqual(self.status(s3)["state"], "done")
        self.assertEqual(len(fake.payloads), 2)
        self.assertEqual(fake.payloads[1]["timestamp_granularities"], ["segment", "word"])  # times are kept
        self.assertIn("text 0", s3.objects[TRANSCRIPT].decode())

    def test_both_optional_features_dropped_in_order(self):
        s3 = FakeS3()
        seed(s3, part_count=1)
        deps, fake, _ = make_deps(s3, lambda p: (_ for _ in ()).throw(OpenRouterError(400, "bad"))
                                  if ("keyterms" in p or p.get("diarize")) else ok(p))
        transcriber.handler(event(), None, deps)
        self.assertEqual(self.status(s3)["state"], "done")
        self.assertEqual([("keyterms" in p, bool(p.get("diarize"))) for p in fake.payloads],
                         [(True, True), (False, True), (False, False)])

    def test_speaker_labels_disabled(self):
        s3 = FakeS3()
        seed(s3, part_count=1)
        deps, fake, _ = make_deps(s3, ok, diarize=False)
        transcriber.handler(event(), None, deps)
        self.assertNotIn("diarize", fake.payloads[0])
        self.assertNotIn("Speakers:", s3.objects[TRANSCRIPT].decode())

    def test_model_comes_from_ssm(self):
        s3 = FakeS3()
        seed(s3, part_count=1)
        deps, fake, _ = make_deps(s3, ok, model="openai/whisper-1")
        transcriber.handler(event(), None, deps)
        self.assertEqual(fake.payloads[0]["model"], "openai/whisper-1")
        self.assertIn("Model: openai/whisper-1", s3.objects[TRANSCRIPT].decode())

    def test_vocabulary_rejected_falls_back(self):
        s3 = FakeS3()
        seed(s3, part_count=2)

        def responder(payload):
            if "keyterms" in payload:
                raise OpenRouterError(400, "phraseList too long")
            return ok(payload)

        deps, fake, _ = make_deps(s3, responder)
        transcriber.handler(event(), None, deps)
        self.assertIn("Vocabulary: not applied (rejected by provider)", s3.objects[TRANSCRIPT].decode())
        self.assertEqual(self.status(s3)["state"], "done")
        self.assertEqual(len(fake.payloads), 4)

    def test_keyterms_field_rejected_uses_azure_phrase_list(self):
        # Real OpenRouter behaviour for microsoft/mai-transcribe-2 (observed 2026-11-13).
        s3 = FakeS3()
        seed(s3, part_count=3)

        def responder(payload):
            if "keyterms" in payload:
                raise OpenRouterError(400, "The selected model does not support keyterms. Remove the field "
                                           "or choose a model whose provider supports it.")
            return ok(payload)

        deps, fake, _ = make_deps(s3, responder, parallelism=1)
        transcriber.handler(event(), None, deps)
        text = s3.objects[TRANSCRIPT].decode()
        self.assertIn("Vocabulary: 2 terms (as Azure phrase list)", text)
        self.assertEqual(len(fake.payloads), 4)  # one rejection, then the model is remembered
        for p in fake.payloads[1:]:
            self.assertNotIn("keyterms", p)
            self.assertEqual(p["provider"]["options"]["azure"]["phraseList"]["phrases"], ["FastAPI", "pgvector"])

    def test_phrase_list_also_rejected_drops_vocabulary(self):
        s3 = FakeS3()
        seed(s3, part_count=1)

        def responder(payload):
            if "keyterms" in payload:
                raise OpenRouterError(400, "does not support keyterms")
            if payload.get("provider", {}).get("options", {}).get("azure", {}).get("phraseList"):
                raise OpenRouterError(400, "phraseList exceeds 200 phrases")
            return ok(payload)

        deps, fake, _ = make_deps(s3, responder)
        transcriber.handler(event(), None, deps)
        self.assertIn("Vocabulary: not applied (rejected by provider)", s3.objects[TRANSCRIPT].decode())
        self.assertEqual(len(fake.payloads), 3)

    def test_missing_vocabulary_file(self):
        s3 = FakeS3()
        seed(s3, part_count=1, vocabulary=None)
        deps, fake, _ = make_deps(s3, ok)
        transcriber.handler(event(), None, deps)
        self.assertNotIn("keyterms", fake.payloads[0])
        self.assertIn("Vocabulary: none", s3.objects[TRANSCRIPT].decode())

    def test_failure_then_retry_reuses_cached_parts(self):
        s3 = FakeS3()
        seed(s3, part_count=3)

        def flaky(payload):
            if part_index(payload) == 1:
                raise OpenRouterError(402, "Insufficient credits")
            return ok(payload)

        deps, fake, _ = make_deps(s3, flaky, parallelism=1)
        transcriber.handler(event(), None, deps)
        status = self.status(s3)
        self.assertEqual(status["state"], "failed")
        self.assertIn("insufficient credits", status["error"])
        self.assertNotIn(TRANSCRIPT, s3.objects)

        deps2, fake2, _ = make_deps(s3, ok)
        transcriber.handler(event(), None, deps2)
        self.assertEqual(self.status(s3)["state"], "done")
        self.assertEqual([part_index(p) for p in fake2.payloads], [1])  # parts 0 and 2 were cached

    def test_done_is_noop(self):
        s3 = FakeS3()
        seed(s3, part_count=1)
        deps, fake, _ = make_deps(s3, ok)
        transcriber.handler(event(), None, deps)
        transcriber.handler(event(), None, deps)
        self.assertEqual(len(fake.payloads), 1)

    def test_placeholder_key_fails_clearly(self):
        s3 = FakeS3()
        seed(s3, part_count=1)
        deps, fake, _ = make_deps(s3, ok, key="REPLACE_ME")
        transcriber.handler(event(), None, deps)
        self.assertIn("set-openrouter-key.sh", self.status(s3)["error"])
        self.assertEqual(fake.payloads, [])

    def test_unknown_model(self):
        s3 = FakeS3()
        seed(s3, part_count=1)

        def not_found(payload):
            raise OpenRouterError(404, "No endpoints found")

        deps, _, _ = make_deps(s3, not_found, model="nope/model")
        transcriber.handler(event(), None, deps)
        self.assertIn("'nope/model' not found", self.status(s3)["error"])
        self.assertIn(core.part_key(RID, 0, "wav"), s3.objects)  # audio kept for Retry

    def test_ignores_non_manifest_keys(self):
        s3 = FakeS3()
        deps, fake, _ = make_deps(s3, ok)
        out = transcriber.handler({"Records": [{"s3": {"object": {"key": "audio/x/part-000.wav"}}}]}, None, deps)
        self.assertEqual(out, {"results": []})

    def test_url_encoded_key(self):
        s3 = FakeS3()
        seed(s3, part_count=1)
        deps, fake, _ = make_deps(s3, ok)
        ev = {"Records": [{"s3": {"object": {"key": core.manifest_key(RID).replace("/", "%2F")}}}]}
        transcriber.handler(ev, None, deps)
        self.assertEqual(self.status(s3)["state"], "done")


FOLDER = f"2026-11-11_14-30-05_{RID}"
TIMING = "timings/2026-11/2026-11-11_14-30-05_3f2c9a1b.json"


def timed(payload):
    """Two words a second, from 1 s into the part."""
    n = len(base64.b64decode(payload["input_audio"]["data"]))
    words = f"Part of {n} bytes. Next one here.".split()
    return {"text": " ".join(words), "usage": {"cost": 0.001, "seconds": 300},
            "words": [{"word": w, "start": 1 + i / 2, "end": 1.4 + i / 2} for i, w in enumerate(words)]}


def seed_wav(s3, seconds=(300.032, 2), folder=FOLDER, missing=()):
    parts = []
    for i, sec in enumerate(seconds):
        key = core.part_key(folder, i, "wav")
        size = round(sec * 32000)
        if i not in missing:
            s3.put_object(Bucket="b", Key=key, Body=wav.header(size) + bytes([i + 1]) * size)
        parts.append({"index": i, "key": key, "contentType": "audio/wav"})
    req = core.validate_complete_request({"startedAt": "2026-11-11T22:30:05Z", "tzOffsetMinutes": -480,
                                          "durationSeconds": 302, "partCount": len(seconds)}, NOW)
    s3.put_object(Bucket="b", Key=core.manifest_key(folder),
                  Body=json.dumps(core.build_manifest(RID, req, parts, "sub", NOW)).encode())
    return {"Records": [{"s3": {"object": {"key": core.manifest_key(folder)}}}]}


class PlaybackTests(unittest.TestCase):
    """Spec 005: sentence times, joined audio, and upgrading old recordings."""

    def test_new_recording_gets_times_and_joined_audio(self):
        s3 = FakeS3()
        ev = seed_wav(s3)
        deps, fake, _ = make_deps(s3, timed, diarize=False)
        transcriber.handler(ev, None, deps)
        self.assertEqual(json.loads(s3.objects[core.status_key(RID)])["state"], "done")
        self.assertIn(f"work/{FOLDER}/part-000.json", s3.objects)
        self.assertEqual(fake.payloads[0]["timestamp_granularities"], ["segment", "word"])

        joined = s3.objects[f"audio/{FOLDER}/recording.wav"]
        size = round(300.032 * 32000) + 2 * 32000
        self.assertEqual(joined[:44], wav.header(size))
        self.assertEqual(len(joined), 44 + size)
        self.assertEqual((joined[44], joined[-1]), (1, 2))

        doc = json.loads(s3.objects[TIMING])
        body = core.split_transcript(s3.objects[TRANSCRIPT].decode())[1]
        self.assertEqual(doc["bodyLength"], len(body))
        self.assertAlmostEqual(doc["durationSeconds"], 302.032)
        self.assertEqual([body[a:b] for a, b, *_ in doc["sentences"]][1::2], ["Next one here.", "Next one here."])
        self.assertEqual(doc["sentences"][2][2], 301.03)  # 300.032 + 1, not 301: pieces are longer than 300 s
        self.assertEqual({s[4] for s in doc["sentences"]}, {0})

    def test_playback_failure_keeps_transcript(self):
        for fail in [("upload_part_copy", "recording.wav"), ("put_object", "timings/")]:
            s3 = FakeS3()
            ev = seed_wav(s3, seconds=(300, 300))
            s3.fail_on = fail
            deps, _, _ = make_deps(s3, timed, diarize=False)
            transcriber.handler(ev, None, deps)
            self.assertEqual(json.loads(s3.objects[core.status_key(RID)])["state"], "done")
            self.assertIn(TRANSCRIPT, s3.objects)
            self.assertEqual(s3.uploads, {})  # nothing half-finished left behind

    def test_word_times_rejected(self):
        # A model that names the problem keeps its vocabulary; an unclear 400 drops features in order.
        for message, calls, vocabulary in [("verbose_json is not supported", 2, "Vocabulary: 1 terms"),
                                           ("bad request", 3, "Vocabulary: not applied")]:
            s3 = FakeS3()
            ev = seed_wav(s3, seconds=(10,))
            s3.put_object(Bucket="b", Key="config/vocabulary.txt", Body=b"FastAPI")

            def responder(payload, message=message):
                if payload["response_format"] == "verbose_json":
                    raise OpenRouterError(400, message)
                return {"text": "One here. Two here."}

            deps, fake, _ = make_deps(s3, responder, diarize=False)
            transcriber.handler(ev, None, deps)
            self.assertEqual(len(fake.payloads), calls)
            self.assertIn(vocabulary, s3.objects[TRANSCRIPT].decode())
            self.assertEqual([s[4] for s in json.loads(s3.objects[TIMING])["sentences"]], [1, 1])  # estimated

    def test_renamed_recording_with_expired_status_is_not_billed_again(self):
        s3 = FakeS3()
        ev = seed_wav(s3)
        s3.put_object(Bucket="b", Key=TRANSCRIPT, Body=b"Recorded: x\n\nSaved.\n")
        deps, fake, _ = make_deps(s3, timed)
        transcriber.handler(ev, None, deps)
        self.assertEqual(fake.payloads, [])
        self.assertEqual(s3.objects[TRANSCRIPT], b"Recorded: x\n\nSaved.\n")

    def old_recording(self, s3, text, **kwargs):
        seed_wav(s3, folder=RID, **kwargs)
        s3.put_object(Bucket="b", Key=TRANSCRIPT, Body=f"AI title: T\nRecorded: x\n\n{text}\n",
                      Metadata={"recording-id": RID})
        return {"action": "add-timings", "key": TRANSCRIPT}

    def test_add_timings_keeps_the_transcript(self):
        s3 = FakeS3()
        ev = self.old_recording(s3, "Part of some bites. Next one here!", seconds=(4,))
        s3.put_object(Bucket="b", Key=core.work_key(RID, 0),
                      Body=json.dumps({"index": 0, "model": "m", "text": "Part of some bites. Next one here!"}))
        before = s3.objects[TRANSCRIPT]
        deps, fake, _ = make_deps(s3, timed, diarize=False)
        out = transcriber.handler(ev, None, deps)
        self.assertEqual((out["state"], out["sentences"], out["approximate"], out["cost"]), ("done", 2, 0, 0.001))
        self.assertEqual(s3.objects[TRANSCRIPT], before)
        self.assertEqual(json.loads(s3.objects[core.work_key(RID, 0)])["text"], "Part of some bites. Next one here!")
        self.assertIn(f"audio/{RID}/recording.wav", s3.objects)
        self.assertEqual(json.loads(s3.objects[TIMING])["sentences"][1][2], 3.0)

        self.assertEqual(transcriber.handler(ev, None, deps)["state"], "skipped")
        del s3.objects[TIMING]  # paid results are cached, so a second pass is free
        self.assertEqual(transcriber.handler(ev, None, deps)["cost"], 0)
        self.assertEqual(len(fake.payloads), 1)

    def test_add_timings_with_a_missing_piece(self):
        s3 = FakeS3()
        ev = self.old_recording(s3, "Part of it. Next one here.", seconds=(300, 300, 2), missing=(1,))
        deps, _, _ = make_deps(s3, timed, diarize=False)
        self.assertEqual(transcriber.handler(ev, None, deps)["state"], "done")
        doc = json.loads(s3.objects[TIMING])
        self.assertEqual((doc["gaps"], doc["durationSeconds"]), ([[300.0, 600.0]], 602.0))
        joined = s3.objects[f"audio/{RID}/recording.wav"]
        self.assertEqual((joined[44 + 400 * 32000], joined[-1]), (0, 3))

    def test_add_timings_without_audio_or_with_an_error(self):
        s3 = FakeS3()
        s3.put_object(Bucket="b", Key=TRANSCRIPT, Body=b"H: x\n\nHi.", Metadata={"recording-id": RID})
        deps, _, _ = make_deps(s3, timed)
        self.assertEqual(transcriber.handler({"action": "add-timings", "key": TRANSCRIPT}, None, deps)["state"], "skipped")
        self.assertEqual(transcriber.handler({"action": "add-timings", "key": "../x"}, None, deps)["state"], "failed")


if __name__ == "__main__":
    unittest.main()
