// node frontend/tests/sync.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as sync from '../sync.js';

const body = 'Hello there. How are you? Fine 🎉 thanks.\n\nGood bye.\n';
const timing = { v: 1, bodyLength: body.length, sentences: [[0, 12, 1, 2, 0], [13, 25, 2.1, 3, 0], [26, 41, 10, 12, 1], [43, 52, 13, 14, 0]] };
const s = sync.readSentences(timing, body);

test('offsets match the text', () => {
  assert.deepEqual(s.map((x) => body.slice(x.from, x.to)), ['Hello there.', 'How are you?', 'Fine 🎉 thanks.', 'Good bye.']);
  assert.deepEqual(s.map((x) => x.approximate), [false, false, true, false]);
});

test('timing that does not fit the text is ignored', () => {
  assert.equal(sync.readSentences({ ...timing, bodyLength: 3 }, body), null);
  assert.equal(sync.readSentences({ ...timing, v: 2 }, body), null);
  assert.equal(sync.readSentences({ ...timing, sentences: [[5, 2, 0, 1, 0]] }, body), null);
  assert.equal(sync.readSentences({ ...timing, sentences: [] }, body), null);
  assert.equal(sync.readSentences(null, body), null);
});

test('sentences around a time', () => {
  assert.deepEqual(sync.around(s, 0), { previous: null, current: null, next: 0 });
  assert.deepEqual(sync.around(s, 1.5), { previous: null, current: 0, next: 1 });
  assert.deepEqual(sync.around(s, 2.1), { previous: 0, current: 1, next: 2 });
  assert.deepEqual(sync.around(s, 6), { previous: 1, current: null, next: 2 }); // silence
  assert.deepEqual(sync.around(s, 99), { previous: 3, current: null, next: null });
  assert.deepEqual(sync.around([], 1), { previous: null, current: null, next: null });
});

test('search', () => {
  assert.deepEqual(sync.search(body, 'GOOD'), [[43, 47]]);
  assert.deepEqual(sync.search(body, '  thanks.  good '), [[34, 47]]); // across sentences and lines
  assert.equal(sync.search(body, 'o').length, 5);
  assert.deepEqual(sync.search(body, '.*'), []); // not a pattern
  assert.deepEqual(sync.search(body, '   '), []);
  assert.equal(sync.sentenceAtOffset(s, 34), 2);
  assert.equal(sync.sentenceAtOffset(s, 42), 2);
});

test('long sentences are shortened around the moment', () => {
  const long = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');
  const one = { from: 0, to: long.length, start: 0, end: 100 };
  assert.match(sync.excerpt(long, one, 0), /^word0 .* …$/);
  assert.match(sync.excerpt(long, one, 50), /^… .*word50.* …$/);
  assert.match(sync.excerpt(long, one, 100), /^… .*word99$/);
  assert.ok(sync.excerpt(long, one, 50).length < 170);
});

test('clock', () => assert.deepEqual([0, 75, 3675].map(sync.clock), ['0:00', '1:15', '1:01:15']));

test('a 3-hour transcript stays fast', () => {
  const big = 'Some words are spoken here now. '.repeat(5000);
  const many = Array.from({ length: 5000 }, (_, i) => ({ from: i * 32, to: i * 32 + 31, start: i * 2, end: i * 2 + 1.8 }));
  const began = performance.now();
  for (let t = 0; t < 10000; t++) sync.around(many, t);
  assert.ok(performance.now() - began < 100);
  const searched = performance.now();
  assert.equal(sync.search(big, 'spoken here').length, 5000);
  assert.ok(performance.now() - searched < 300); // SC-006
});
