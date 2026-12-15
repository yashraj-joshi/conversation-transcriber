// Transcripts tab: list, viewer, audio player and search (specs 004 and 005).
import * as api from './api.js';
import { AuthError } from './auth.js';
import * as library from './library.js';
import { Player } from './player.js';
import * as store from './store.js';
import * as sync from './sync.js';
import { $, el, notify } from './ui.js';

const DELETED = '__deleted__';
const PREFETCH = 5;
const SKIP_SECONDS = 10;
const SAVE_POSITION_MS = 5000;
const listName = (month) => (month === DELETED ? 'deleted' : month);

let host = null;          // { requireSignIn, show, isVisible, isRecording, onDeviceListChanged }
let selectedMonth = null;
let monthsCache = [];
let openKey = null;
let openText = '';
let openVersion = null;
let openAudio = null;
let openRun = 0;          // raised whenever another transcript is opened

const isDeleted = (key) => key.startsWith('trash/');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function fmtDay(iso) {
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

function headerFields(text) {
  const fields = {};
  for (const line of text.split('\n\n')[0].split('\n')) {
    const i = line.indexOf(': ');
    if (i > 0 && !(line.slice(0, i) in fields)) fields[line.slice(0, i)] = line.slice(i + 2);
  }
  return fields;
}

// --- list ----------------------------------------------------------------------------------------

/** Show the saved months and list at once, then refresh them (FR-019). */
export async function loadMonths() {
  const session = library.session();
  const saved = await library.getList('months');
  if (session !== library.session()) return;
  if (saved && !monthsCache.length) renderMonths(saved);
  let months;
  try {
    months = await api.listMonths();
  } catch (err) {
    if (session !== library.session()) return;
    if (err instanceof AuthError) return host.requireSignIn(err.message);
    if (!saved) notify(`Could not load transcripts: ${offlineText(err)}`);
    return;
  }
  if (session !== library.session()) return;
  library.putList('months', months, session);
  library.prune((key) => !isDeleted(key) && !months.includes(key.split('/')[1]));
  renderMonths(months);
}

/** Wake the server and refresh the months while the owner is still on the first screen (research R8). */
export async function warm() {
  const session = library.session();
  try {
    library.putList('months', await api.listMonths(), session);
  } catch { /* the Transcripts tab reports problems */ }
}

function renderMonths(months) {
  monthsCache = months;
  if (selectedMonth !== DELETED && !months.includes(selectedMonth)) selectedMonth = months[0] || DELETED;
  const chip = (value, label) => el('button', {
    type: 'button', class: `month${value === DELETED ? ' deleted' : ''}`, role: 'tab',
    'aria-selected': value === selectedMonth ? 'true' : 'false',
    onclick: () => { selectedMonth = value; $('tx-items').replaceChildren(); renderMonths(monthsCache); },
  }, label);
  $('months').replaceChildren(
    ...months.map((m) => chip(m, new Date(`${m}-01T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }))),
    chip(DELETED, 'Deleted'));
  loadItems(selectedMonth);
}

function itemButton(item, deleted) {
  const [date, time] = item.recordedAt.split(' ');
  const when = new Date(`${date}T${time}`);
  const whenText = `${when.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} · ${when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  return el('button', {
    type: 'button', class: `tx-item${item.key === openKey ? ' active' : ''}`, 'data-key': item.key,
    onclick: () => openTranscript(item.key),
  },
  el('span', { class: 'tx-item-title' }, item.title || whenText),
  el('span', { class: 'tx-item-date' }, item.title ? whenText : (deleted ? '' : 'No title yet')),
  item.summary ? el('span', { class: 'tx-item-summary' }, item.summary) : null,
  deleted ? el('span', { class: 'tx-item-deleted' }, `Deleted ${fmtDay(item.deletedAt)} · removed permanently ${fmtDay(item.purgeAt)}`) : null);
}

function renderItems(month, items) {
  $('tx-items').replaceChildren(...items.map((item) => el('li', {}, itemButton(item, month === DELETED))));
  $('tx-empty').hidden = items.length > 0;
  $('tx-empty').textContent = month === DELETED
    ? 'Nothing deleted. Deleted transcripts stay here for 90 days.'
    : (monthsCache.length ? 'No transcripts in this month.' : 'No transcripts yet.');
}

async function loadItems(month) {
  const session = library.session();
  const current = () => session === library.session() && month === selectedMonth;
  const saved = await library.getList(listName(month));
  if (!current()) return;
  if (saved) renderItems(month, saved);
  let items;
  try {
    items = month === DELETED ? await api.listDeleted() : await api.listTranscripts(month);
  } catch (err) {
    if (session !== library.session()) return;
    if (err instanceof AuthError) return host.requireSignIn(err.message);
    if (!saved && current()) notify(`Could not load ${month === DELETED ? 'deleted transcripts' : month}: ${offlineText(err)}`);
    return;
  }
  if (session !== library.session()) return;
  library.putList(listName(month), items, session);
  const prefix = month === DELETED ? 'trash/' : `transcripts/${month}/`;
  const keys = new Set(items.map((i) => i.key));
  library.prune((key) => key.startsWith(prefix) && !keys.has(key)); // deleted on another device (FR-023)
  if (!current()) return;
  if (!same(items, saved)) renderItems(month, items);
  if (month !== DELETED) prefetch(items, current);
}

/** Save the newest transcripts in the background, one at a time, so that a first open is instant too. */
async function prefetch(items, current) {
  if (navigator.connection?.saveData) return;
  const session = library.session();
  for (const { key } of items.slice(0, PREFETCH)) {
    if (!current() || !host.isVisible()) return;
    if (await library.getTranscript(key)) continue;
    try {
      await library.putTranscript(key, await api.getTranscript(key), session);
    } catch {
      return;
    }
  }
}

function offlineText(err) {
  return navigator.onLine ? err.message : 'you are offline.';
}

// --- viewer --------------------------------------------------------------------------------------

function clearViewer() {
  openRun++;
  savePosition();
  player.unload();
  openKey = null;
  openText = '';
  openVersion = null;
  openAudio = null;
  openTiming = null;
  $('tx-query').value = '';
  $('tx-title').textContent = 'Select a transcript';
  $('tx-meta').textContent = '';
  for (const id of ['tx-summary', 'tx-deleted-banner', 'tx-details', 'tx-search', 'player']) $(id).hidden = true;
  renderBody('', null);
  for (const id of ['tx-copy', 'tx-share', 'tx-download', 'tx-delete', 'tx-restore']) $(id).disabled = true;
  $('tx-delete').hidden = false;
  $('tx-restore').hidden = true;
  $('tx-layout').classList.remove('has-selection');
  markActive();
}

function markActive() {
  document.querySelectorAll('.tx-item').forEach((b) => b.classList.toggle('active', b.dataset.key === openKey));
}

export async function openTranscript(key) {
  if (!host.isVisible()) {
    selectedMonth = isDeleted(key) ? DELETED : key.split('/')[1];
    host.show();
  }
  if (key !== openKey) clearViewer();
  const run = ++openRun;
  const session = library.session();
  const current = () => run === openRun && session === library.session();
  openKey = key;
  markActive();
  $('tx-layout').classList.add('has-selection');
  const saved = await library.getTranscript(key);
  if (!current()) return;
  if (saved) renderTranscript(saved);
  else if (!openText) $('tx-title').textContent = 'Loading…';

  let fresh;
  try {
    fresh = await api.getTranscript(key, saved?.version);
  } catch (err) {
    if (!current()) return;
    if (err instanceof AuthError) return host.requireSignIn(err.message);
    if (err.status === 404) {
      library.forget(key);
      clearViewer();
      loadItems(selectedMonth);
      notify('This transcript was deleted or moved. Check the Deleted section.');
    } else if (!saved) {
      $('tx-title').textContent = navigator.onLine ? 'Could not load transcript' : 'Not available offline';
      renderBody(navigator.onLine ? err.message : 'This transcript has not been opened on this device yet. Connect to the internet to read it.', null);
    }
    return;
  }
  if (fresh.notModified) return;
  library.putTranscript(key, fresh, session);
  if (current()) renderTranscript(fresh);
}

function renderTranscript(doc) {
  if (doc.version === openVersion) return;
  const first = openVersion === null;
  const textChanged = doc.text !== openText || !same(doc.timing, openTiming);
  openText = doc.text;
  openVersion = doc.version;
  openAudio = doc.audio || { state: 'none' };
  const deleted = isDeleted(openKey);
  const fields = headerFields(openText);
  const { header, body } = sync.splitTranscript(openText);
  $('tx-title').textContent = fields.Title || fields['AI title'] || openKey.split('/').pop().replace(/\.txt$/, '');
  $('tx-meta').textContent = [fields.Recorded, fields.Duration].filter(Boolean).join(' · ');
  $('tx-summary').textContent = fields.Summary || '';
  $('tx-summary').hidden = !fields.Summary;
  $('tx-header').textContent = header;
  $('tx-details').hidden = false;
  if (textChanged) {
    const y = window.scrollY;
    openTiming = doc.timing || null;
    renderBody(body, openTiming);
    if (first) window.scrollTo(0, 0);
    else window.scrollTo(0, y); // an update in the background must not move the reader
  }
  $('tx-search').hidden = false;

  const canShare = typeof navigator.share === 'function';
  $('tx-copy').disabled = false;
  $('tx-share').hidden = !canShare;
  $('tx-share').disabled = false;
  $('tx-download').hidden = canShare;
  $('tx-download').disabled = false;
  $('tx-delete').hidden = deleted;
  $('tx-delete').disabled = deleted;
  $('tx-restore').hidden = !deleted;
  $('tx-restore').disabled = !deleted;
  $('tx-deleted-banner').hidden = !deleted;
  if (deleted) $('tx-deleted-banner').textContent = 'This transcript is in Deleted. It is removed permanently 90 days after it was deleted. Restore it to keep it.';
  preparePlayer();
}

// --- transcript text -----------------------------------------------------------------------------

let openTiming = null;
let bodyText = '';
let sentences = null;     // timed sentences, or null when the text can't follow the audio
let rows = [];            // one element per sentence
let pieces = [];          // [{ from, to, node }] text nodes in body order, for highlighting matches

function renderBody(body, timing) {
  bodyText = body;
  sentences = sync.readSentences(timing, body);
  rows = [];
  pieces = [];
  shownAt = { current: undefined };
  const box = $('tx-text');
  const add = (from, to) => {
    const node = document.createTextNode(body.slice(from, to));
    pieces.push({ from, to, node });
    return node;
  };
  box.classList.toggle('timed', !!sentences);
  if (!sentences) {
    box.replaceChildren(add(0, body.length));
  } else {
    const out = document.createDocumentFragment();
    let last = 0;
    const between = (to) => {
      const extra = body.slice(last, to).trim();
      if (!extra) return;
      const label = extra.match(/^\[[\d:]+\] (.+):$/); // "[00:00:02] Speaker 1:" -> "Speaker 1"
      out.append(el('p', { class: label ? 'speaker' : 'untimed' }, label ? label[1] : add(body.indexOf(extra, last), to)));
    };
    sentences.forEach((s, i) => {
      between(s.from);
      const time = sync.clock(s.start);
      const row = el('div', { class: 'sentence', 'data-i': i },
        el('button', {
          type: 'button', class: 'at', tabindex: i ? -1 : 0, title: s.approximate ? 'Approximate time' : null,
          'aria-label': `Play from ${s.approximate ? 'about ' : ''}${time}`,
        }, `${s.approximate ? '~' : ''}${time}`),
        el('span', { class: 'said' }, add(s.from, s.to)));
      rows.push(row);
      out.append(row);
      last = s.to;
    });
    between(body.length);
    box.replaceChildren(out);
  }
  runSearch();
}

function onTextClick(e) {
  const row = e.target.closest('.sentence');
  if (!row || !sentences || openAudio?.state !== 'available') return;
  if (!e.target.closest('.at') && !getSelection().isCollapsed) return; // the owner is selecting text
  following = true;
  player.seek(sentences[row.dataset.i].start);
  if (!host.isRecording()) player.play();
}

/** Up and Down move between sentence times, so that Tab doesn't have to pass hundreds of them. */
function onTextKey(e) {
  const row = e.target.closest('.at')?.parentElement;
  if (!row || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
  const next = rows[Number(row.dataset.i) + (e.key === 'ArrowDown' ? 1 : -1)];
  e.preventDefault();
  if (next) next.firstChild.focus();
}

// --- player --------------------------------------------------------------------------------------

const player = new Player((key) => api.getAudioLink(key), {
  isQuiet: (t) => !sentences || sync.around(sentences, t).current === null,
});
let dragging = false;
let following = true;
let shownAt = { current: undefined };
let frame = 0;
let savedPositionAt = 0;

async function preparePlayer() {
  const box = $('player');
  const { state, removesAt } = openAudio;
  box.hidden = false;
  box.classList.toggle('no-audio', state !== 'available');
  if (state !== 'available') {
    player.unload();
    $('pl-note').textContent = state === 'expired' ? `Audio was removed on ${fmtDay(removesAt)}.` : 'Audio is not available for this transcript.';
    return;
  }
  if (player.key === openKey) return renderPlayer();
  const run = openRun;
  const key = openKey;
  const position = await library.getPosition(key);
  if (run !== openRun || key !== openKey || player.key === key || openAudio?.state !== 'available') return;
  const duration = openTiming?.durationSeconds || 0;
  const at = position && (!duration || position.seconds < duration - 5) ? position.seconds : 0;
  following = true;
  if (position?.rate) $('pl-rate').value = String(position.rate);
  player.load(key, { title: $('tx-title').textContent, duration, position: at });
  player.setRate(Number($('pl-rate').value) || 1);
  renderPlayer();
}

function playerNote() {
  const { problem } = player;
  if (host.isRecording()) return 'Playback is off while recording.';
  if (problem === 'offline') return player.wanted ? 'Connection lost. Playback continues when you are back online.' : 'You are offline. Audio needs a connection.';
  if (problem === 'gone') return 'Audio is not available for this transcript.';
  if (problem === 'signed-out') return 'Sign in again to play audio.';
  if (problem === 'failed') return 'The audio could not be loaded. Press Play to try again.';
  if (player.loading) return navigator.onLine ? 'Loading audio…' : 'Connection lost. Playback continues when you are back online.';
  const gap = (openTiming?.gaps || []).find(([a, b]) => player.position >= a && player.position < b);
  if (gap) return `The audio from ${sync.clock(gap[0])} to ${sync.clock(gap[1])} is missing.`;
  if (!sentences) return 'This transcript has no timestamps, so the text cannot follow the audio.';
  return openAudio?.removesAt ? `Audio kept until ${fmtDay(openAudio.removesAt)}.` : '';
}

function renderPlayer() {
  if (!player.key || $('player').hidden) return;
  const slider = $('pl-slider');
  const duration = player.duration || 1;
  if (Number(slider.max) !== duration) {
    slider.max = duration;
    drawMarks();
  }
  $('pl-play').textContent = player.playing ? 'Pause' : 'Play';
  $('pl-play').disabled = host.isRecording();
  $('pl-length').textContent = sync.clock(player.duration);
  $('pl-note').textContent = playerNote();
  if (!dragging) showTime(player.position);
  if (player.playing && !frame) frame = requestAnimationFrame(paint);
}

/** Once per frame while playing or dragging. The browser pauses this while the page is hidden. */
function paint() {
  frame = 0;
  showTime(dragging ? Number($('pl-slider').value) : player.position);
  if (player.playing) frame = requestAnimationFrame(paint);
}

/** Update the clock, slider, preview and highlight for a moment. Runs every frame, so it only touches the page
 *  when something visible changes. Never waits for audio (FR-004). */
function showTime(time) {
  const slider = $('pl-slider');
  if (!dragging) slider.value = time;
  const text = sync.clock(time);
  if (text !== shownAt.clock) {
    shownAt.clock = text;
    $('pl-time').textContent = text;
  }
  if (!sentences) {
    for (const id of ['pl-previous', 'pl-current', 'pl-next']) if ($(id).textContent) $(id).textContent = '';
    slider.setAttribute('aria-valuetext', text);
    return;
  }
  const near = sync.around(sentences, time);
  const line = (i) => (i === null ? '' : sync.excerpt(bodyText, sentences[i], time));
  const lines = [line(near.previous), line(near.current), line(near.next)];
  if (!same(lines, shownAt.lines)) {
    shownAt.lines = lines;
    ['pl-previous', 'pl-current', 'pl-next'].forEach((id, n) => { $(id).textContent = lines[n]; });
    slider.setAttribute('aria-valuetext', `${text}. ${lines[1]}`);
  }
  if (near.current !== shownAt.current) {
    rows[shownAt.current]?.classList.remove('now');
    shownAt.current = near.current;
    const row = rows[near.current];
    if (row) {
      row.classList.add('now');
      if (player.playing && following && !dragging) bringIntoView(row);
    }
  }
  updateFollow();
}

function bringIntoView(row) {
  const { top, bottom } = row.getBoundingClientRect();
  const limit = $('player').getBoundingClientRect().top;
  if (top < $('tx-search').getBoundingClientRect().bottom + 8 || bottom > limit - 60) row.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function updateFollow() {
  const hide = following || !player.playing;
  if ($('pl-follow').hidden !== hide) $('pl-follow').hidden = hide;
}

function stopFollowing() {
  if (player.playing && following) {
    following = false;
    updateFollow();
  }
}

function endDrag() {
  if (!dragging) return;
  dragging = false;
  following = true;
  shownAt.current = undefined; // scroll to the new place
  document.querySelector('.sentence.now')?.classList.remove('now');
  player.seek(Number($('pl-slider').value));
}

function savePosition() {
  if (!player.key) return;
  savedPositionAt = Date.now();
  library.putPosition(player.key, { seconds: player.position, rate: player.rate || 1 });
}

export function pausePlayback() {
  if (player.key) player.pause();
}

/** The recorder started or stopped. */
export function recordingChanged() {
  renderPlayer();
}

// --- search --------------------------------------------------------------------------------------

let matches = [];
let matchIndex = -1;
let searchTimer = null;
const canHighlight = typeof Highlight === 'function' && typeof CSS !== 'undefined' && 'highlights' in CSS;

function pieceAt(pos) {
  let lo = 0;
  let hi = pieces.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pieces[mid].from <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** The parts of a match that are on screen; a phrase can cross sentences. */
function rangesOf([from, to]) {
  const out = [];
  for (let i = Math.max(0, pieceAt(from)); i < pieces.length && pieces[i].from < to; i++) {
    const p = pieces[i];
    const a = Math.max(from, p.from);
    const b = Math.min(to, p.to);
    if (a >= b) continue;
    const range = document.createRange();
    range.setStart(p.node, a - p.from);
    range.setEnd(p.node, b - p.from);
    out.push(range);
  }
  return out;
}

function runSearch() {
  const query = $('tx-query').value;
  matches = sync.search(bodyText, query).filter((m) => rangesOf(m).length);
  matchIndex = -1;
  const none = !matches.length;
  $('tx-found').textContent = query.trim() ? (none ? 'No matches' : `${matches.length} match${matches.length === 1 ? '' : 'es'}`) : '';
  $('tx-prev').disabled = none;
  $('tx-next').disabled = none;
  paintMatches();
  drawMarks();
}

function paintMatches() {
  document.querySelectorAll('.has-match').forEach((r) => r.classList.remove('has-match'));
  if (canHighlight) {
    CSS.highlights.set('ct-match', new Highlight(...matches.flatMap(rangesOf)));
    CSS.highlights.set('ct-current', new Highlight(...(matchIndex < 0 ? [] : rangesOf(matches[matchIndex]))));
  } else {
    (matchIndex < 0 ? matches : [matches[matchIndex]]).forEach((m) =>
      rangesOf(m).forEach((r) => (r.startContainer.parentElement.closest('.sentence') || r.startContainer.parentElement).classList.add('has-match')));
  }
}

function goToMatch(step) {
  if (!matches.length) return;
  matchIndex = matchIndex < 0 ? (step > 0 ? 0 : matches.length - 1) : (matchIndex + step + matches.length) % matches.length;
  $('tx-found').textContent = `${matchIndex + 1} of ${matches.length}`;
  paintMatches();
  const [range] = rangesOf(matches[matchIndex]);
  const row = range.startContainer.parentElement.closest('.sentence');
  if (row) row.scrollIntoView({ block: 'center' });
  else window.scrollTo({ top: window.scrollY + range.getBoundingClientRect().top - window.innerHeight / 3 });
  if (sentences && player.key) {
    following = true;
    player.seek(sentences[sync.sentenceAtOffset(sentences, matches[matchIndex][0])].start); // stays playing or paused
  }
}

/** Where the matches fall in the recording, drawn behind the slider. */
function drawMarks() {
  const canvas = $('pl-marks');
  const width = canvas.clientWidth;
  if (!width) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = width * scale;
  canvas.height = canvas.clientHeight * scale;
  if (!sentences || !matches.length || !player.duration) return;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = getComputedStyle(canvas).color;
  const thumb = 10 * scale; // the slider's thumb can't reach the very edges
  for (const [from] of matches) {
    const { start } = sentences[sync.sentenceAtOffset(sentences, from)];
    ctx.fillRect(thumb + (start / player.duration) * (canvas.width - 2 * thumb) - scale, 0, 2 * scale, canvas.height);
  }
}

// --- actions -------------------------------------------------------------------------------------

async function deleteOpenTranscript() {
  if (!openKey || isDeleted(openKey)) return;
  const key = openKey;
  const name = $('tx-title').textContent;
  if (!window.confirm(`Delete "${name}"?\n\nIt moves to Deleted, where you can restore it for 90 days. Its raw audio is removed now.`)) return;
  $('tx-delete').disabled = true;
  player.pause();
  try {
    const result = await api.deleteTranscript(key);
    if (result.recordingId) await store.deleteRecording(result.recordingId).catch(() => {});
    if (openKey === key) clearViewer();
    await library.forget(key);
    notify(`Deleted. Restore it from Deleted until ${fmtDay(result.purgeAt)}.`);
    loadMonths();
    host.onDeviceListChanged();
  } catch (err) {
    if (err instanceof AuthError) return host.requireSignIn(err.message);
    $('tx-delete').disabled = false;
    notify(`Delete failed: ${err.message}`);
  }
}

async function restoreOpenTranscript() {
  if (!openKey || !isDeleted(openKey)) return;
  const trashKey = openKey;
  $('tx-restore').disabled = true;
  try {
    const { key } = await api.restoreTranscript(trashKey);
    library.forget(trashKey);
    notify('Transcript restored.');
    selectedMonth = key.split('/')[1];
    loadMonths();
    openTranscript(key);
  } catch (err) {
    if (err instanceof AuthError) return host.requireSignIn(err.message);
    $('tx-restore').disabled = false;
    notify(err.status === 409 ? 'Cannot restore: a transcript with the same name already exists.' : `Restore failed: ${err.message}`);
  }
}

async function copyTranscript() {
  try {
    await navigator.clipboard.writeText(openText);
    notify('Transcript copied.');
  } catch {
    const range = document.createRange();
    range.selectNodeContents($('tx-text'));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    notify('Press Cmd/Ctrl+C to copy the selected text.');
  }
}

async function shareTranscript() {
  try {
    await navigator.share({ title: $('tx-title').textContent, text: openText });
  } catch (err) {
    if (err?.name !== 'AbortError') downloadTranscript();
  }
}

function downloadTranscript() {
  const url = URL.createObjectURL(new Blob([openText], { type: 'text/plain;charset=utf-8' }));
  const a = el('a', { href: url, download: (openKey || 'transcript.txt').split('/').pop() });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- keyboard ------------------------------------------------------------------------------------

function onKey(e) {
  if (!host.isVisible() || e.metaKey || e.ctrlKey || e.altKey || !openKey) return;
  if (e.target.closest('input, textarea, select')) return;
  if (e.key === '/' && !$('tx-search').hidden) {
    e.preventDefault();
    $('tx-query').focus();
  } else if (player.key && !host.isRecording()) {
    if (e.key === ' ' && !e.target.closest('button, a, summary')) player.toggle();
    else if (e.key === 'k') player.toggle();
    else if (e.key === 'ArrowLeft') player.skip(-SKIP_SECONDS);
    else if (e.key === 'ArrowRight') player.skip(SKIP_SECONDS);
    else return;
    e.preventDefault();
  }
}

// --- wiring --------------------------------------------------------------------------------------

/** Forget what is on screen and stop playback (sign-out, session expiry). */
export function reset() {
  clearViewer();
  selectedMonth = null;
  monthsCache = [];
  $('months').replaceChildren();
  $('tx-items').replaceChildren();
}

export function init(options) {
  host = options;
  $('tx-back').addEventListener('click', () => { // the list is hidden on a phone while reading
    player.pause();
    $('tx-layout').classList.remove('has-selection');
  });
  $('tx-copy').addEventListener('click', copyTranscript);
  $('tx-share').addEventListener('click', shareTranscript);
  $('tx-download').addEventListener('click', downloadTranscript);
  $('tx-delete').addEventListener('click', deleteOpenTranscript);
  $('tx-restore').addEventListener('click', restoreOpenTranscript);
  $('tx-text').addEventListener('click', onTextClick);
  $('tx-text').addEventListener('keydown', onTextKey);

  $('tx-query').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 60); });
  $('tx-search').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(searchTimer); if (matchIndex < 0) runSearch(); goToMatch(1); });
  $('tx-prev').addEventListener('click', () => goToMatch(-1));

  player.addEventListener('change', () => { renderPlayer(); if (!player.playing) savePosition(); });
  player.addEventListener('time', () => {
    if (!dragging && document.hidden) showTime(player.position);
    if (Date.now() - savedPositionAt > SAVE_POSITION_MS) savePosition();
  });
  $('pl-play').addEventListener('click', () => { following = true; player.toggle(); });
  $('pl-back').addEventListener('click', () => player.skip(-SKIP_SECONDS));
  $('pl-forward').addEventListener('click', () => player.skip(SKIP_SECONDS));
  $('pl-rate').addEventListener('change', () => { player.setRate(Number($('pl-rate').value)); savePosition(); });
  $('pl-follow').addEventListener('click', () => {
    following = true;
    updateFollow();
    rows[sync.around(sentences || [], player.position).current ?? sync.lastStarted(sentences || [], player.position)]?.scrollIntoView({ block: 'center' });
  });

  const slider = $('pl-slider');
  slider.addEventListener('input', () => {
    dragging = true;
    if (!frame) frame = requestAnimationFrame(paint);
  });
  // 'change' doesn't fire if the thumb returns to where it started, so watch for the release as well.
  for (const type of ['change', 'pointerup', 'pointercancel', 'touchend', 'blur']) slider.addEventListener(type, () => setTimeout(endDrag, 0));
  slider.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, PageDown: -30, PageUp: 30 }[e.key];
    if (!step) return;
    e.preventDefault();
    player.skip(step);
  });

  window.addEventListener('wheel', stopFollowing, { passive: true });
  window.addEventListener('touchmove', (e) => { if (!e.target.closest('#player')) stopFollowing(); }, { passive: true });
  window.addEventListener('resize', drawMarks);
  window.addEventListener('pagehide', savePosition);
  document.addEventListener('visibilitychange', () => { if (document.hidden) savePosition(); });
  document.addEventListener('keydown', onKey);
}
