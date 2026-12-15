"""Upgrade recordings made before spec 005 (contract: specs/005-audio-playback-sync/contracts/upgrade-command.md).

Run through upgrade-recordings.sh. Uses the owner's AWS CLI credentials, so the Lambda functions never need
permission to delete audio.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend", "src"))
import core  # noqa: E402
import wav  # noqa: E402

DEFAULT_COST_PER_SECOND = 0.10 / 3600


class Aws:
    """The few AWS CLI calls this needs (tests replace it)."""

    def __init__(self, bucket: str, function: str):
        self.bucket, self.function = bucket, function

    def _run(self, *args) -> dict:
        done = subprocess.run(["aws", *args, "--output", "json"], capture_output=True, text=True)
        if done.returncode:
            raise RuntimeError(done.stderr.strip() or f"aws {args[0]} {args[1]} failed")
        return json.loads(done.stdout) if done.stdout.strip() else {}

    def list(self, prefix: str) -> dict:
        """{key: (size, etag)}"""
        out = self._run("s3api", "list-objects-v2", "--bucket", self.bucket, "--prefix", prefix)
        return {o["Key"]: (o["Size"], o["ETag"]) for o in out.get("Contents") or []}

    def read_json(self, key: str) -> dict:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "object")
            self._run("s3api", "get-object", "--bucket", self.bucket, "--key", key, path)
            with open(path, encoding="utf-8") as f:
                return json.load(f)

    def write_json(self, key: str, data: dict) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "object")
            with open(path, "w", encoding="utf-8") as f:
                json.dump(data, f)
            self._run("s3api", "put-object", "--bucket", self.bucket, "--key", key, "--body", path,
                      "--content-type", "application/json")

    def copy(self, source: str, target: str) -> None:
        self._run("s3api", "copy-object", "--bucket", self.bucket, "--copy-source", f"{self.bucket}/{source}",
                  "--key", target)

    def delete(self, key: str) -> None:
        self._run("s3api", "delete-object", "--bucket", self.bucket, "--key", key)

    def invoke(self, payload: dict) -> dict:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "out")
            self._run("lambda", "invoke", "--function-name", self.function, "--cli-binary-format", "raw-in-base64-out",
                      "--cli-read-timeout", "900", "--payload", json.dumps(payload), path)
            with open(path, encoding="utf-8") as f:
                return json.load(f)


def survey(aws) -> list:
    """One entry per recording folder: what it is and what it still needs."""
    audio, work = aws.list("audio/"), aws.list("work/")
    transcripts, timings = aws.list("transcripts/"), aws.list("timings/")
    out = []
    for folder in sorted({k.split("/")[1] for k in audio if k.count("/") == 2}):
        item = {"folder": folder, "rename_to": None, "transcript": None, "needs_timings": False,
                "cost": 0.0, "note": None}
        out.append(item)
        try:
            rid = core.folder_recording_id(folder)
        except core.ValidationError:
            item["note"] = "not a recording folder"
            continue
        if core.manifest_key(folder) not in audio:
            item["note"] = "unfinished upload"
            continue
        manifest = aws.read_json(core.manifest_key(folder))
        started = core.parse_started_at(manifest["startedAt"])
        transcript = core.transcript_key(rid, started, manifest["tzOffsetMinutes"])
        if transcript not in transcripts:
            item["note"] = "no transcript yet"
            continue
        item["transcript"] = transcript
        dated = core.recording_folder(rid, started, manifest["tzOffsetMinutes"])
        item["rename_to"] = dated if dated != folder else None
        item["needs_timings"] = (core.joined_audio_key(folder) not in audio
                                 or core.timing_key(transcript) not in timings)
        if item["needs_timings"]:
            for part in manifest["parts"]:
                record = aws.read_json(core.work_key(folder, part["index"])) \
                    if core.work_key(folder, part["index"]) in work else {}
                if "timed" in record or part["key"] not in audio:
                    continue
                seconds = (audio[part["key"]][0] - wav.HEADER_BYTES) / wav.BYTES_PER_SECOND
                paid, billed = record.get("cost"), record.get("seconds")
                item["cost"] += seconds * (paid / billed if paid and billed else DEFAULT_COST_PER_SECOND)
    return out


def rename(aws, folder: str, target: str) -> None:
    """Copy, verify, then delete. The manifest goes last, so a dated folder with a manifest is complete."""
    sources = {}
    for area in ("audio", "work"):
        sources.update(aws.list(f"{area}/{folder}/"))
    manifest_key = core.manifest_key(folder)
    moves = {k: k.replace(f"/{folder}/", f"/{target}/", 1) for k in sources if k != manifest_key}
    for source, copy in moves.items():
        aws.copy(source, copy)
    copies = {}
    for area in ("audio", "work"):
        copies.update(aws.list(f"{area}/{target}/"))
    for source, copy in moves.items():
        size, etag = sources[source]
        # An ETag with "-" describes how a large file was uploaded, not its content, so only sizes compare.
        if copy not in copies or copies[copy][0] != size or ("-" not in etag and copies[copy][1] != etag):
            raise RuntimeError(f"copy of {source} does not match; nothing was deleted")
    manifest = aws.read_json(manifest_key)
    for part in manifest["parts"]:
        part["key"] = moves.get(part["key"], part["key"].replace(f"/{folder}/", f"/{target}/", 1))
    core.validate_manifest(manifest)
    aws.write_json(core.manifest_key(target), manifest)
    if aws.read_json(core.manifest_key(target)) != manifest:
        raise RuntimeError("new manifest does not match; nothing was deleted")
    for source in [*moves, manifest_key]:
        aws.delete(source)


def main(argv=None, aws=None, ask=input) -> int:
    parser = argparse.ArgumentParser(prog="upgrade-recordings.sh")
    parser.add_argument("--bucket", required=True)
    parser.add_argument("--function", required=True)
    parser.add_argument("--rename", action="store_true", help="rename old folders (free)")
    parser.add_argument("--timings", action="store_true", help="join audio and add sentence times (paid)")
    parser.add_argument("--yes", action="store_true", help="don't ask before paying")
    args = parser.parse_args(argv)
    aws = aws or Aws(args.bucket, args.function)

    items = survey(aws)
    to_rename = [i for i in items if i["rename_to"]]
    to_time = [i for i in items if i["needs_timings"]]
    cost = sum(i["cost"] for i in to_time)
    for i in items:
        needs = [text for wanted, text in [
            (i["rename_to"], f"rename to {i['rename_to']}"),
            (i["needs_timings"], f"add times (about US${i['cost']:.4f})")] if wanted]
        print(f"{i['folder']}\n    {i['note'] or '; '.join(needs) or 'up to date'}")
    print(f"\n{len(items)} recordings | {len(to_rename)} to rename | {len(to_time)} need times, about US${cost:.2f}")

    failed = 0
    if args.rename:
        for i in to_rename:
            try:
                rename(aws, i["folder"], i["rename_to"])
                print(f"renamed  {i['folder']} -> {i['rename_to']}")
            except Exception as exc:  # noqa: BLE001 - report and go on with the next recording
                failed += 1
                print(f"FAILED   {i['folder']}: {exc}")
    if args.timings and to_time:
        if cost and not args.yes and ask(f"Spend about US${cost:.2f} of OpenRouter credit? [y/N] ").strip().lower() != "y":
            print("Nothing was spent.")
            return 1 if failed else 0
        spent = 0.0
        for i in to_time:
            try:
                out = aws.invoke({"action": "add-timings", "key": i["transcript"]})
            except Exception as exc:  # noqa: BLE001
                out = {"state": "failed", "error": str(exc)}
            spent += out.get("cost") or 0
            if out.get("state") == "done":
                print(f"done     {i['transcript']}: {out['sentences']} sentences, {out['approximate']} approximate")
            else:
                failed += out.get("state") != "skipped"
                print(f"{'skipped ' if out.get('state') == 'skipped' else 'FAILED  '} {i['transcript']}: "
                      f"{out.get('error') or out.get('errorMessage') or 'already up to date'}")
        print(f"Spent US${spent:.4f}.")
    if not (args.rename or args.timings) and (to_rename or to_time):
        print("Nothing was changed. Use --rename, then --timings.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
