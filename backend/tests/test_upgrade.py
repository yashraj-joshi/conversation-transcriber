"""Spec 005: scripts/upgrade_recordings.py against in-memory S3 and the real transcriber code."""
import contextlib
import io
import json
import os
import sys
import unittest

import fakes
import core
import transcriber
from test_transcriber import FOLDER, RID, TRANSCRIPT, TIMING, make_deps, seed_wav, timed

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "scripts"))
import upgrade_recordings  # noqa: E402

TEXT = "Part of it. Next one here."


class FakeAws:
    def __init__(self, s3, deps):
        self.s3, self.deps, self.corrupt = s3, deps, False

    def list(self, prefix):
        return {k: (len(v), self.s3._etag(k)) for k, v in self.s3.objects.items() if k.startswith(prefix)}

    def read_json(self, key):
        return json.loads(self.s3.objects[key])

    def write_json(self, key, data):
        self.s3.put_object("b", key, json.dumps(data))
        transcriber.handler({"Records": [{"s3": {"object": {"key": key}}}]}, None, self.deps)  # S3 sends this event

    def copy(self, source, target):
        self.s3.copy_object("b", target, {"Key": source})
        if self.corrupt:
            self.s3.objects[target] = b"broken"

    def delete(self, key):
        self.s3.delete_object("b", key)

    def invoke(self, payload):
        return transcriber.handler(payload, None, self.deps)


class UpgradeTests(unittest.TestCase):
    def setUp(self):
        self.s3 = fakes.FakeS3()
        seed_wav(self.s3, folder=RID)
        for i in range(2):
            self.s3.put_object("b", core.work_key(RID, i), json.dumps(
                {"index": i, "model": "m", "text": TEXT, "cost": 0.0083, "seconds": 300}))
        self.s3.put_object("b", TRANSCRIPT, f"Recorded: x\n\n{TEXT}\n\n{TEXT}\n", Metadata={"recording-id": RID})
        self.s3.put_object("b", "audio/aaaaaaaa-1234-4abc-8def-0123456789ab/part-000.wav", b"x")  # upload in progress
        self.before = dict(self.s3.objects)
        self.deps, self.client, _ = make_deps(self.s3, timed, diarize=False)
        self.aws = FakeAws(self.s3, self.deps)

    def run_it(self, *flags, answer="y"):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = upgrade_recordings.main(["--bucket", "b", "--function", "f", *flags], aws=self.aws, ask=lambda q: answer)
        return code, out.getvalue()

    def test_preview_changes_nothing(self):
        code, out = self.run_it()
        self.assertEqual((code, self.s3.objects), (0, self.before))
        self.assertIn("2 recordings | 1 to rename | 1 need times, about US$0.01", out)
        self.assertIn("unfinished upload", out)

    def test_rename_then_timings(self):
        self.assertEqual(self.run_it("--rename")[0], 0)
        self.assertFalse([k for k in self.s3.objects if f"/{RID}/" in k])
        self.assertEqual(self.s3.objects[core.part_key(FOLDER, 0, "wav")], self.before[core.part_key(RID, 0, "wav")])
        self.assertEqual(self.client.payloads, [])  # the new manifest did not start a paid transcription
        self.assertIn("audio/aaaaaaaa-1234-4abc-8def-0123456789ab/part-000.wav", self.s3.objects)

        code, out = self.run_it("--timings")
        self.assertEqual(code, 0)
        self.assertIn("4 sentences, 0 approximate", out)
        self.assertIn(TIMING, self.s3.objects)
        self.assertIn(core.joined_audio_key(FOLDER), self.s3.objects)
        self.assertEqual(self.s3.objects[TRANSCRIPT], self.before[TRANSCRIPT])

        code, out = self.run_it("--rename", "--timings")
        self.assertIn("0 to rename | 0 need times", out)
        self.assertEqual(len(self.client.payloads), 2)

    def test_timings_before_rename_also_works(self):
        self.run_it("--timings", "--yes")
        self.assertEqual(self.run_it("--rename")[0], 0)
        self.assertIn(core.joined_audio_key(FOLDER), self.s3.objects)
        self.assertIn("0 to rename | 0 need times", self.run_it()[1])

    def test_declining_spends_nothing(self):
        self.assertIn("Nothing was spent", self.run_it("--timings", answer="")[1])
        self.assertEqual(self.client.payloads, [])

    def test_bad_copy_deletes_nothing(self):
        self.aws.corrupt = True
        code, out = self.run_it("--rename")
        self.assertEqual(code, 1)
        self.assertIn("nothing was deleted", out)
        for key, data in self.before.items():
            self.assertEqual(self.s3.objects[key], data)


if __name__ == "__main__":
    unittest.main()
