"""Spec 005: joining WAV pieces."""
import io
import unittest
import wave

import fakes  # noqa: F401 - sets the import path
import wav

MB = 1024 * 1024


class WavTests(unittest.TestCase):
    def test_header_is_a_valid_wav(self):
        with wave.open(io.BytesIO(wav.header(64000) + bytes(64000))) as w:
            self.assertEqual((w.getnchannels(), w.getframerate(), w.getsampwidth(), w.getnframes()), (1, 16000, 2, 32000))

    def test_data_bytes(self):
        self.assertEqual(wav.data_bytes(wav.header(100), 144), 100)
        self.assertEqual(wav.data_bytes(wav.header(0), 144), 100)  # trusts the real size, not the header
        self.assertIsNone(wav.data_bytes(b"ID3" + bytes(41), 144))
        self.assertIsNone(wav.data_bytes(wav.header(0), 44))
        stereo = bytearray(wav.header(100))
        stereo[22] = 2
        self.assertIsNone(wav.data_bytes(bytes(stereo), 144))

    def test_usual_recording(self):
        segs = [("a", 9 * MB), ("b", 9 * MB), ("c", 100)]
        self.assertEqual(wav.join_plan(segs), [("buffer", [segs[0]]), ("copy", segs[1]), ("copy", segs[2])])
        self.assertEqual(wav.join_plan(segs[:1]), [("buffer", segs[:1])])
        self.assertEqual(wav.join_plan([]), [])

    def test_every_plan_is_valid(self):
        import itertools
        for sizes in itertools.product([1, 3 * MB, 9 * MB], repeat=4):
            for silent in range(5):
                segs = [(None if i == silent else str(i), s) for i, s in enumerate(sizes)]
                steps = wav.join_plan(segs)
                flat = [s for kind, x in steps for s in (x if kind == "buffer" else [x])]
                self.assertEqual(flat, segs)
                self.assertEqual(steps[0][0], "buffer")  # carries the header
                for n, (kind, x) in enumerate(steps[:-1]):
                    total = sum(s for _, s in x) if kind == "buffer" else x[1]
                    self.assertGreaterEqual(total + (44 if n == 0 else 0), wav.MIN_UPLOAD_PART)
                self.assertTrue(all(x[0] for kind, x in steps if kind == "copy"))


if __name__ == "__main__":
    unittest.main()
