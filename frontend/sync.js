// Which sentence is at a given time, and where a search matches. Pure functions (spec 005 research R2, R11).

export const APPROXIMATE = 1;

/** Split a transcript file into header and body. Offsets in the timing data count from the start of the body. */
export function splitTranscript(text) {
  const i = text.indexOf('\n\n');
  return i < 0 ? { header: text, body: '' } : { header: text.slice(0, i), body: text.slice(i + 2) };
}

/** Timed sentences [{ from, to, start, end, approximate }], or null if the timing data doesn't fit this text. */
export function readSentences(timing, body) {
  if (!timing || timing.v !== 1 || timing.bodyLength !== body.length || !Array.isArray(timing.sentences)) return null;
  const out = [];
  let last = 0;
  for (const [from, to, start, end, flags] of timing.sentences) {
    if (!(from >= last && to > from && to <= body.length && end >= start)) return null;
    out.push({ from, to, start, end, approximate: (flags & APPROXIMATE) !== 0 });
    last = to;
  }
  return out.length ? out : null;
}

/** Index of the last sentence that starts at or before `time`, or -1. */
export function lastStarted(sentences, time) {
  let lo = 0;
  let hi = sentences.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sentences[mid].start <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

const LINGER = 0.4; // keep a sentence highlighted through the short breath after it

/** { previous, current, next } sentence indexes at `time`; null where there is none. During a silence `current`
 *  is null and the neighbours are the sentences around it. */
export function around(sentences, time) {
  const i = lastStarted(sentences, time);
  const at = (n) => (n >= 0 && n < sentences.length ? n : null);
  if (i >= 0 && time <= sentences[i].end + LINGER) return { previous: at(i - 1), current: i, next: at(i + 1) };
  return { previous: at(i), current: null, next: at(i + 1) };
}

/** Index of the sentence containing text offset `pos`, else the nearest one before it (or the first). */
export function sentenceAtOffset(sentences, pos) {
  let lo = 0;
  let hi = sentences.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sentences[mid].from <= pos) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

/** Every match of a word or phrase as [from, to], ignoring case and line breaks between words. */
export function search(body, query, limit = 5000) {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const pattern = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'giu');
  const out = [];
  for (const m of body.matchAll(pattern)) {
    out.push([m.index, m.index + m[0].length]);
    if (out.length === limit) break;
  }
  return out;
}

/** Shorten a long sentence for the preview, keeping the part being spoken at `time`. */
export function excerpt(text, sentence, time, max = 160) {
  const s = text.slice(sentence.from, sentence.to).replace(/\s+/g, ' ');
  if (s.length <= max) return s;
  const share = sentence.end > sentence.start ? (time - sentence.start) / (sentence.end - sentence.start) : 0;
  const middle = Math.min(1, Math.max(0, share)) * s.length;
  let from = Math.max(0, Math.min(s.length - max, Math.round(middle - max / 2)));
  let to = from + max;
  if (from > 0) from = s.indexOf(' ', from) + 1 || from;
  if (to < s.length) to = s.lastIndexOf(' ', to);
  return `${from > 0 ? '… ' : ''}${s.slice(from, to)}${to < s.length ? ' …' : ''}`;
}

/** 75 -> "1:15", 3675 -> "1:01:15" */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const two = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}
