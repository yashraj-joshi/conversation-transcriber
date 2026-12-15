"""Sentence times from word times (spec 005 FR-012..FR-014; research R2, R3). Pure functions."""

from __future__ import annotations

import re
from difflib import SequenceMatcher

VERSION = 1
PAUSE_SECONDS = 2.0      # a silence this long ends a sentence
LONG_SENTENCE = 30       # words; longer sentences are split at a comma
MAX_SENTENCE = 40        # words; hard limit
APPROXIMATE = 1          # flag bit

_WIDE = "\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff"  # scripts written without spaces: one token per character
_TOKEN_RE = re.compile(rf"[{_WIDE}][^\w\s]*|[^\s{_WIDE}]+")
_LABEL_RE = re.compile(r"^\[\d+:\d\d:\d\d\] [^:\n]{1,40}: ", re.M)
_END_RE = re.compile(r"[.?!…。？！][\"'”’)\]]*$")
_ABBREVIATION_RE = re.compile(r"^[\"'“‘(\[]*(?:(?:mr|mrs|ms|dr|prof|st|vs|inc|ltd|jr|sr|approx)|(?:[a-z]\.)*[a-z])\.$", re.I)


def _norm(token: str) -> str:
    return re.sub(r"[^\w]", "", token).casefold() or token


def _tokens(text: str, start: int, end: int) -> list:
    """(start, end) of each word in text[start:end], skipping `[00:00:02] Speaker 1: ` labels."""
    labels = [m.span() for m in _LABEL_RE.finditer(text, start, end)]
    out, k = [], 0
    for m in _TOKEN_RE.finditer(text, start, end):
        while k < len(labels) and labels[k][1] <= m.start():
            k += 1
        if k < len(labels) and labels[k][0] <= m.start():
            continue
        out.append(m.span())
    return out


def _split_words(words) -> list:
    """[token, start, end, speaker] per token; a word holding several tokens shares its time between them."""
    out = []
    for w in words:
        parts = _TOKEN_RE.findall(w[0])
        step = (w[2] - w[1]) / len(parts) if parts else 0
        for i, part in enumerate(parts):
            out.append((part, w[1] + i * step, w[1] + (i + 1) * step, w[3] if len(w) > 3 else None))
    return out


def _match(text: str, tokens: list, words: list, t0: float, t1: float) -> list:
    """A time for each token: [start, end, speaker, exact]. Unmatched tokens are spread over the gap."""
    result = [None] * len(tokens)
    a, b = [_norm(text[s:e]) for s, e in tokens], [_norm(w[0]) for w in words]
    if a == b:
        blocks = [(0, 0, len(a))]
    else:
        blocks = SequenceMatcher(None, a, b, autojunk=len(a) > 5000).get_matching_blocks()
    for i, j, n in blocks:
        for k in range(n):
            _, start, end, speaker = words[j + k]
            result[i + k] = [start, end, speaker, True]
    i = 0
    while i < len(result):
        if result[i] is not None:
            i += 1
            continue
        j = i
        while j < len(result) and result[j] is None:
            j += 1
        lo = result[i - 1][1] if i else t0
        hi = max(lo, result[j][0] if j < len(result) else t1)
        base = tokens[i][0]
        span = max(1, tokens[j - 1][1] - base)
        for k in range(i, j):
            s, e = tokens[k]
            result[k] = [lo + (hi - lo) * (s - base) / span, lo + (hi - lo) * (e - base) / span, None, False]
        i = j
    return result


def _ends_sentence(token: str, following: str) -> bool:
    if not _END_RE.search(token):
        return False
    if token.endswith(".") and (_ABBREVIATION_RE.match(token) or following[:1].islower()):
        return False
    return True


def _split_long(text: str, tokens: list, group: list) -> list:
    out = []
    while len(group) > LONG_SENTENCE:
        cut = next((n for n in range(LONG_SENTENCE, 5, -1)
                    if text[tokens[group[n - 1]][0]:tokens[group[n - 1]][1]][-1] in ",;:，、；："), None)
        if cut is None:
            if len(group) <= MAX_SENTENCE:
                break
            cut = MAX_SENTENCE
        out.append(group[:cut])
        group = group[cut:]
    return out + [group]


def _sentences(text: str, tokens: list, times: list) -> list:
    groups, current = [], []
    for i, (s, e) in enumerate(tokens):
        current.append(i)
        if i + 1 < len(tokens):
            nxt = tokens[i + 1]
            speakers = times[i][2], times[i + 1][2]
            if not ("\n" in text[e:nxt[0]]
                    or _ends_sentence(text[s:e], text[nxt[0]:nxt[1]])
                    or (times[i][3] and times[i + 1][3] and times[i + 1][0] - times[i][1] >= PAUSE_SECONDS)
                    or (None not in speakers and speakers[0] != speakers[1])):
                continue
        groups += _split_long(text, tokens, current)
        current = []
    out = []
    for g in groups:
        exact = sum(1 for i in g if times[i][3])
        out.append((tokens[g[0]][0], tokens[g[-1]][1], times[g[0]][0], times[g[-1]][1],
                    0 if exact * 2 >= len(g) else APPROXIMATE))
    return out


def build_sentences(body: str, groups: list) -> list:
    """Timed sentences `[c0, c1, t0, t1, flags]` for a transcript body.

    Each group is {"range": (start, end) in body, "words": [[text, start, end, speaker?]] with times from the
    start of the recording, "start": seconds, "end": seconds}. Offsets in the result count UTF-16 units, as
    JavaScript does.
    """
    found = []
    for g in groups:
        tokens = _tokens(body, *g["range"])
        if tokens:
            found += _sentences(body, tokens, _match(body, tokens, _split_words(g["words"]), g["start"], g["end"]))
    offsets = _utf16_offsets(body)
    out, last = [], 0.0
    for c0, c1, t0, t1, flags in found:
        t0 = max(last, t0)
        t1 = max(t0, t1)
        last = t0
        out.append([offsets(c0), offsets(c1), round(t0, 2), round(t1, 2), flags])
    return out


def utf16_length(text: str) -> int:
    return len(text) + sum(1 for c in text if ord(c) > 0xFFFF)


def _utf16_offsets(text: str):
    wide = [i for i, c in enumerate(text) if ord(c) > 0xFFFF]
    if not wide:
        return lambda i: i
    from bisect import bisect_left

    return lambda i: i + bisect_left(wide, i)


def part_ranges(body: str, texts: list):
    """Where each part's text sits in the body, or None if the body is not these texts joined."""
    ranges, at = [], 0
    for text in (t.strip() for t in texts):
        if not text:
            ranges.append((at, at))
            continue
        start = at + 2 if at else 0
        if body[start:start + len(text)] != text or (at and body[at:start] != "\n\n"):
            return None
        at = start + len(text)
        ranges.append((start, at))
    return ranges if not body[at:].strip() else None


def part_offsets(seconds: list) -> list:
    """Start of each part in the recording, from measured lengths (never index x 300; research R3)."""
    out, at = [], 0.0
    for s in seconds:
        out.append(at)
        at += s
    return out


def build_groups(body: str, texts: list, words_per_part: list, seconds: list) -> list:
    """Groups for build_sentences. Falls back to matching the whole body when parts can't be located."""
    starts = part_offsets(seconds)
    shifted = [[[w[0], w[1] + at, w[2] + at, *w[3:]] for w in words or []]
               for words, at in zip(words_per_part, starts)]
    ranges = part_ranges(body, texts)
    if ranges is None:
        return [{"range": (0, len(body)), "words": [w for part in shifted for w in part],
                 "start": 0.0, "end": sum(seconds)}]
    return [{"range": r, "words": w, "start": at, "end": at + s}
            for r, w, at, s in zip(ranges, shifted, starts, seconds)]


def timing_document(recording_id: str, body: str, sentences: list, duration: float, gaps: list, audio_stored_at) -> dict:
    return {
        "v": VERSION,
        "recordingId": recording_id,
        "durationSeconds": round(duration, 3),
        "bodyLength": utf16_length(body),
        "audioStoredAt": audio_stored_at,
        "gaps": gaps,
        "sentences": sentences,
    }
