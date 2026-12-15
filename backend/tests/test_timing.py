"""Spec 005: words -> timed sentences."""
import unittest

import fakes  # noqa: F401 - sets the import path
import timing


def words(text, start=0.0, step=0.5, speaker=None):
    return [[w, start + i * step, start + i * step + 0.4] + ([speaker] if speaker else [])
            for i, w in enumerate(text.split())]


def build(body, spoken=None, **kw):
    spoken = body if spoken is None else spoken
    w = spoken if isinstance(spoken, list) else words(spoken, **kw)
    return timing.build_sentences(body, [{"range": (0, len(body)), "words": w, "start": 0.0, "end": 60.0}])


def texts(body, sentences):
    raw = body.encode("utf-16-le")  # read offsets as JavaScript does
    return [raw[a * 2:b * 2].decode("utf-16-le") for a, b, *_ in sentences]


class SentenceTests(unittest.TestCase):
    def test_punctuation_and_abbreviations(self):
        body = "Hi there. Dr. Smith paid $3.50 to J. Doe, e.g. today. Really? No. \"Yes!\" ok"
        s = build(body)
        self.assertEqual(texts(body, s), ["Hi there.", "Dr. Smith paid $3.50 to J. Doe, e.g. today.", "Really?",
                                          "No.", "\"Yes!\"", "ok"])
        self.assertEqual(s[0], [0, 9, 0.0, 0.9, 0])
        self.assertEqual(s[1][2], 1.0)

    def test_pause_ends_a_sentence(self):
        body = "so anyway then later"
        w = words("so anyway") + words("then later", start=5)
        self.assertEqual(texts(body, build(body, w)), ["so anyway", "then later"])

    def test_long_sentences_are_split(self):
        comma = " ".join(["word"] * 20) + ", " + " ".join(["word"] * 18)
        self.assertEqual([len(t.split()) for t in texts(comma, build(comma))], [20, 18])
        none = " ".join(["word"] * 95)
        self.assertEqual([len(t.split()) for t in texts(none, build(none))], [40, 40, 15])

    def test_offsets_count_utf16_units(self):
        body = "Great 🎉🎉 job. Next one."
        s = build(body)
        self.assertEqual(texts(body, s), ["Great 🎉🎉 job.", "Next one."])
        self.assertEqual(timing.utf16_length(body), len(body) + 2)

    def test_text_without_spaces(self):
        body = "今天很好。明天见。"
        w = [["今天", 0, 1], ["很好。", 1, 2], ["明天", 2, 3], ["见。", 3, 4]]
        s = build(body, w)
        self.assertEqual(texts(body, s), ["今天很好。", "明天见。"])
        self.assertEqual(s[1][2], 2.0)

    def test_speaker_labels_are_not_spoken(self):
        body = "[00:00:00] Speaker 1: Hi all.\n\n[00:00:01] Speaker 2: Hello."
        s = build(body, words("Hi all.", speaker="Speaker 1") + words("Hello.", start=1, speaker="Speaker 2"))
        self.assertEqual(texts(body, s), ["Hi all.", "Hello."])
        self.assertEqual([x[4] for x in s], [0, 0])

    def test_slightly_different_words_are_aligned(self):
        body = "We moved the service to Fargate. It works well now. Thanks everyone."
        s = build(body, "We move the service to far gate. It works now. Thanks everyone.")
        self.assertEqual(len(s), 3)
        self.assertEqual([x[4] for x in s], [0, 0, 0])
        self.assertEqual(s[2][2], 5.0)  # "Thanks" is the 11th spoken word

    def test_no_word_times_gives_estimates(self):
        body = "One two. Three four five six. Seven."
        s = build(body, [])
        self.assertEqual([x[4] for x in s], [1, 1, 1])
        self.assertEqual((s[0][2], s[-1][3]), (0.0, 60.0))
        self.assertTrue(all(a[3] <= b[2] + 0.01 for a, b in zip(s, s[1:])) or s[0][2] < s[1][2] < s[2][2])

    def test_times_never_go_backwards(self):
        body = "One. Two. Three."
        s = build(body, [["One.", 5, 6], ["Two.", 3, 4], ["Three.", 7, 8]])
        self.assertEqual([x[2] for x in s], [5, 5, 7])
        self.assertTrue(all(x[2] <= x[3] for x in s))

    def test_parts_use_measured_lengths(self):
        body = "One here.\n\nTwo here.\n"
        groups = timing.build_groups(body, ["One here.", "", "Two here."],
                                     [words("One here."), [], words("Two here.")], [300.032, 300.032, 20])
        s = timing.build_sentences(body, groups)
        self.assertEqual(texts(body, s), ["One here.", "Two here."])
        self.assertEqual(s[1][2], 600.06)

    def test_edited_body_falls_back_to_matching_everything(self):
        body = "One thing here.\n\nTwo here.\n"
        groups = timing.build_groups(body, ["One here.", "Two here."], [words("One here."), words("Two here.")], [300, 300])
        self.assertEqual(len(groups), 1)
        self.assertEqual(timing.build_sentences(body, groups)[1][2], 300.0)

    def test_three_hours_is_fast(self):
        import time
        text = " ".join(f"W{i % 997}" + ("." if i % 12 == 11 else "") for i in range(900))
        body = "\n\n".join([text] * 36)
        began = time.perf_counter()
        s = timing.build_sentences(body, timing.build_groups(body, [text] * 36, [words(text, step=.33)] * 36, [300.032] * 36))
        self.assertEqual(len(s), 75 * 36)
        self.assertLess(time.perf_counter() - began, 5)


if __name__ == "__main__":
    unittest.main()
