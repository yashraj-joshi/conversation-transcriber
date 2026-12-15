// UI, views, background upload pipeline, and status polling.
import * as auth from './auth.js';
import * as api from './api.js';
import * as store from './store.js';
import { Recorder, recoverInterrupted, isSupported } from './recorder.js';
import * as importer from './importer.js';
import * as library from './library.js';
import * as viewer from './viewer.js';
import { $, el, notify } from './ui.js';

const recorder = new Recorder();
const POLL_MS = 4000;
const KEEP_DONE = 20;
const STALE_MS = 20 * 60 * 1000; // transcriber Lambda max runtime is 15 min

// --- helpers -------------------------------------------------------------------------------------

function fmtClock(seconds) {
  const s = Math.floor(seconds);
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

function fmtWhen(iso) {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const isTouchApple = () => 'standalone' in navigator && navigator.maxTouchPoints > 1;
const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

function micHelp() {
  return isTouchApple()
    ? 'Microphone access is blocked. On iPhone: Settings → Apps → Safari → Microphone (or Settings → Privacy & Security → Microphone), then reopen the app.'
    : 'Microphone access is blocked. Allow it with the site-settings icon in the address bar. On a Mac also check System Settings → Privacy & Security → Microphone.';
}

// --- views ---------------------------------------------------------------------------------------

let currentView = null;

function show(view) {
  currentView = view;
  for (const v of ['signin', 'record', 'transcripts']) $(`view-${v}`).hidden = v !== view;
  const signedIn = view !== 'signin';
  $('tabs').hidden = !signedIn;
  $('signout').hidden = !signedIn;
  document.querySelectorAll('.tab').forEach((t) => {
    if (t.dataset.view === view) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  });
  if (view === 'transcripts') viewer.loadMonths();
  else viewer.pausePlayback();
  if (view === 'record') renderDeviceList();
}

function requireSignIn(message) {
  if (recorder.state !== 'idle') return; // never interrupt a recording; uploads resume after sign-in
  show('signin');
  if (message) showSignInError(message);
}

function showSignInError(message) {
  $('signin-error').textContent = message;
  $('signin-error').hidden = !message;
}

// --- recording UI --------------------------------------------------------------------------------

let tick = null;
let lastRecorderState = 'idle';

function renderRecorder() {
  const s = recorder.state;
  $('btn-record').hidden = s !== 'idle';
  $('btn-record').disabled = importing;
  $('btn-upload').disabled = s !== 'idle' || importing || !$('import-panel').hidden;
  $('btn-pause').hidden = s === 'idle' || s === 'stopping';
  $('btn-stop').hidden = s === 'idle';
  $('btn-stop').disabled = s === 'stopping';
  $('btn-pause').textContent = s === 'paused' ? 'Resume' : 'Pause';
  $('title').disabled = s !== 'idle';
  $('rec-state').textContent = { idle: 'Ready', recording: 'Recording', paused: 'Paused', stopping: 'Saving…' }[s];
  $('rec-state').dataset.state = s;
  $('timer').textContent = fmtClock(recorder.elapsedSeconds);
  if (s !== lastRecorderState) viewer.recordingChanged();
  lastRecorderState = s;
}

async function startRecording() {
  if (recorder.starting) return; // tapped twice
  if (importing || !$('import-panel').hidden) return notify('Finish or cancel the file upload first.');
  if (!isSupported()) {
    notify('This browser cannot record audio. Use Safari on iPhone, or Chrome, Edge, or Safari on a computer.', { sticky: true });
    return;
  }
  viewer.pausePlayback(); // so that it isn't recorded (spec 005)
  try {
    await recorder.start({ title: $('title').value.trim() || null });
  } catch (err) {
    console.error(err);
    if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) notify(micHelp(), { sticky: true });
    else if (err && err.name === 'NotFoundError') notify('No microphone was found.', { sticky: true });
    else notify(`Could not start recording: ${err?.message || err}`, { sticky: true });
    renderRecorder();
    return;
  }
  tick = setInterval(renderRecorder, 250);
  renderRecorder();
  renderDeviceList();
}

async function stopRecording(reason = 'user') {
  await recorder.stop(reason);
}

recorder.addEventListener('part', () => pump());
recorder.addEventListener('warning', () =>
  notify('Recording will stop automatically in 5 minutes (3-hour limit).', { sticky: true }));
recorder.addEventListener('error', (e) =>
  notify(`Your device could not save the latest audio (${e.detail?.name || e.detail}). Keep this app open: it keeps trying, and nothing is lost meanwhile. Free up storage if the device is full.`, { sticky: true }));
recorder.addEventListener('saved', () => notify('The audio is saved on this device again.'));
recorder.addEventListener('muted', () =>
  notify('The microphone was muted or taken by another app, so this recording may be silent. Check it before you go on.', { sticky: true }));
recorder.addEventListener('stopped', (e) => {
  clearInterval(tick);
  const r = e.detail;
  if (r.discarded) notify('Recording was shorter than 1 second and was discarded.');
  else if (r.reason === 'interrupted') notify('Recording stopped because the app was interrupted (background, sleep, or microphone lost). The audio captured so far was saved.', { sticky: true });
  else if (r.reason === 'limit') notify('Recording reached the 3-hour limit and was stopped. It is being transcribed.', { sticky: true });
  $('title').value = '';
  renderRecorder();
  renderDeviceList();
  if (!auth.isSignedIn()) requireSignIn('Your session expired. The recording is saved on this device and uploads after you sign in.');
  pump();
});

// --- device list ---------------------------------------------------------------------------------

const STATE_LABEL = {
  importing: 'Preparing',
  recording: 'Recording',
  uploading: 'Uploading',
  submitted: 'Transcribing',
  done: 'Done',
  failed: 'Failed',
};

async function renderDeviceList() {
  const list = $('device-list');
  let recs;
  try {
    recs = await store.listRecordings();
  } catch {
    return;
  }
  list.replaceChildren();
  $('device-empty').hidden = recs.length > 0;
  for (const rec of recs) {
    let label = STATE_LABEL[rec.state] || rec.state;
    if (rec.state === 'uploading' || (rec.state === 'recording' && rec.id !== recorder.id)) {
      const left = (await store.listParts(rec.id)).length;
      label = left ? `Uploading (${left} part${left === 1 ? '' : 's'} left)` : 'Uploading';
    }
    const actions = [];
    if (rec.state === 'done' && rec.transcriptKey) {
      actions.push(el('button', { type: 'button', class: 'btn small', onclick: () => viewer.openTranscript(rec.transcriptKey) }, 'Open'));
    }
    if (rec.state === 'failed') {
      actions.push(el('button', { type: 'button', class: 'btn small primary', onclick: () => retry(rec.id) }, 'Retry'));
    }
    if (rec.state === 'done' || rec.state === 'failed') {
      actions.push(el('button', {
        type: 'button', class: 'btn small subtle', title: 'Hide from this list (the stored transcript is kept)', onclick: () => forget(rec.id),
      }, 'Hide'));
    }
    list.append(el('li', { class: 'device-item' },
      el('div', { class: 'device-main' },
        el('span', { class: 'device-title' }, rec.title || fmtWhen(rec.startedAt)),
        el('span', { class: 'device-meta' },
          `${rec.sourceName ? 'File · ' : ''}${rec.title ? `${fmtWhen(rec.startedAt)} · ` : ''}${rec.durationSeconds ? fmtClock(rec.durationSeconds) : ''}`),
        rec.error ? el('span', { class: 'device-error' }, rec.error) : null),
      el('span', { class: `chip ${rec.state}` }, label),
      el('div', { class: 'device-actions' }, actions)));
  }
}

async function forget(id) {
  const rec = await store.getRecording(id);
  if (rec?.state === 'failed' && !window.confirm('This recording has no transcript yet. If you hide it, you can no longer retry it here. Hide it anyway?')) return;
  await store.deleteRecording(id);
  renderDeviceList();
}

async function retry(id) {
  await store.updateRecording(id, { state: 'uploading', error: null, completeError: null });
  renderDeviceList();
  pump();
}

// --- upload pipeline -----------------------------------------------------------------------------

let pumping = false;
let pumpAgain = false;
let retryTimer = null;

async function pump() {
  if (pumping) {
    pumpAgain = true;
    return;
  }
  if (!auth.isSignedIn()) return;
  pumping = true;
  try {
    do {
      pumpAgain = false;
      await pumpOnce();
    } while (pumpAgain);
  } catch (err) {
    handleTransient(err, 'Queue'); // e.g. the browser's database was unavailable
  } finally {
    pumping = false;
  }
}

async function pumpOnce() {
  const recs = await store.listRecordings();
  for (const rec of recs) {
    if (rec.state !== 'recording' && rec.state !== 'uploading') continue;
    try {
      if (rec.state === 'uploading') await store.assembleLeftovers(rec.id);
      const parts = (await store.listParts(rec.id)).sort((a, b) => a.index - b.index);
      for (const part of parts) {
        await api.uploadPart(rec, part);
        await store.deletePart(rec.id, part.index); // only now that the server has it
        renderDeviceList();
      }
    } catch (err) {
      handleTransient(err, 'Upload');
      if (err instanceof api.ApiError) continue; // refused or busy: don't hold up the other recordings
      return;
    }
    if (rec.state === 'uploading') await submit(rec);
  }
  ensurePolling();
  // Keep a small history only.
  const finished = recs.filter((r) => r.state === 'done');
  for (const r of finished.slice(KEEP_DONE)) await store.deleteRecording(r.id);
}

function handleTransient(err, what) {
  if (err instanceof auth.AuthError) {
    requireSignIn(err.message);
    return;
  }
  console.warn(`[${what}]`, err);
  clearTimeout(retryTimer);
  retryTimer = setTimeout(pump, navigator.onLine ? 30_000 : 120_000);
}

async function submit(rec) {
  try {
    const { status, data } = await api.completeRecording(rec);
    if (status === 200 && data.state === 'done') {
      await store.updateRecording(rec.id, { state: 'done', transcriptKey: data.transcriptKey });
    } else {
      await store.updateRecording(rec.id, {
        state: 'submitted', submittedServerAt: data.updatedAt || '', submittedLocalAt: Date.now(),
      });
    }
  } catch (err) {
    if (err instanceof api.ApiError && (err.status === 400 || err.status === 409)) {
      const msg = err.status === 409
        ? `Some audio parts never reached the server (${(err.body?.missing || []).join(', ')}).`
        : err.message;
      await store.updateRecording(rec.id, { state: 'failed', error: msg });
    } else {
      handleTransient(err, 'Submit');
    }
  }
  renderDeviceList();
}

// --- status polling ------------------------------------------------------------------------------

let pollTimer = null;

function ensurePolling() {
  if (!pollTimer) pollTimer = setTimeout(poll, POLL_MS);
}

async function poll() {
  pollTimer = null;
  let active = false;
  try {
    for (const rec of await store.listRecordings()) {
      if (rec.state !== 'submitted') continue;
      active = true;
      const status = await api.getStatus(rec.id);
      if (status.state === 'done') {
        await store.updateRecording(rec.id, { state: 'done', transcriptKey: status.transcriptKey, error: null });
        notify(`Transcript ready: ${rec.title || fmtWhen(rec.startedAt)}`);
        if (currentView === 'transcripts') viewer.loadMonths();
      } else if (status.state === 'failed' && (status.updatedAt || '') >= (rec.submittedServerAt || '')) {
        await store.updateRecording(rec.id, { state: 'failed', error: status.error || 'Transcription failed.' });
      } else if (Date.now() - (rec.submittedLocalAt || Date.now()) > STALE_MS) {
        await store.updateRecording(rec.id, { state: 'failed', error: 'Transcription did not finish in time. Tap Retry.' });
      }
    }
  } catch (err) {
    if (err instanceof auth.AuthError) return requireSignIn(err.message);
    console.warn('[poll]', err);
    active = true;
  }
  renderDeviceList();
  if (active) ensurePolling();
}

// --- file upload (spec 003) ---------------------------------------------------------------------

let importing = false;
let pendingImport = null; // { file, buffer, durationSeconds }

function toLocalInput(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function resetImport() {
  pendingImport = null;
  importing = false;
  $('import-panel').hidden = true;
  $('import-form').hidden = true;
  $('import-go').hidden = true;
  $('import-go').disabled = false;
  $('import-cancel').disabled = false;
  $('import-error').hidden = true;
  $('file-input').value = '';
  renderRecorder();
}

function importError(message) {
  $('import-error').textContent = message;
  $('import-error').hidden = false;
  $('import-status').textContent = '';
  $('import-form').hidden = true;
  $('import-go').hidden = true;
}

async function onFileChosen() {
  const file = $('file-input').files[0];
  if (!file) return;
  pendingImport = null;
  $('import-panel').hidden = false;
  $('import-file').textContent = file.name;
  $('import-error').hidden = true;
  $('import-form').hidden = true;
  $('import-go').hidden = true;
  $('import-status').textContent = `Reading ${(file.size / 1048576).toFixed(1)} MB…`;
  renderRecorder();
  try {
    const decoded = await importer.decodeFile(file);
    if ($('import-panel').hidden) return; // cancelled meanwhile
    pendingImport = { file, ...decoded };
    $('import-status').textContent = `Length ${fmtClock(decoded.durationSeconds)}. Check the title and date, then tap Transcribe.`;
    $('import-title').value = ''; // generated automatically from the transcript (spec 004)
    $('import-when').value = toLocalInput(importer.defaultStart(file, decoded.durationSeconds));
    $('import-form').hidden = false;
    $('import-go').hidden = false;
  } catch (err) {
    console.error('[import]', err);
    importError(err instanceof importer.ImportError ? err.message : `The file could not be read: ${err?.message || err}`);
  }
}

async function startImport() {
  if (!pendingImport || importing) return;
  const when = new Date($('import-when').value);
  if (Number.isNaN(when.getTime())) return importError('Enter a valid date and time.');
  if (when.getTime() > Date.now() + 5 * 60 * 1000) {
    $('import-error').textContent = 'The recording date cannot be in the future.';
    $('import-error').hidden = false;
    return;
  }
  importing = true;
  $('import-go').disabled = true;
  $('import-cancel').disabled = true;
  $('import-error').hidden = true;
  renderRecorder();
  try {
    await importer.prepare(pendingImport.buffer, {
      title: $('import-title').value.trim(),
      startedAt: when,
      sourceName: pendingImport.file.name,
    }, (done, total) => {
      $('import-status').textContent = `Preparing part ${done} of ${total}…`;
    });
    notify('File queued. It uploads and transcribes like a recording.');
    resetImport();
    renderDeviceList();
    pump();
  } catch (err) {
    console.error('[import]', err);
    importing = false;
    $('import-cancel').disabled = false;
    importError(`Preparing the file failed: ${err?.message || err}`);
    renderRecorder();
  }
}

// --- saved transcripts (spec 005) -----------------------------------------------------------------

/** Signed out or expired: remove transcripts from the screen and the device. The recording queue stays. */
async function forgetLibrary() {
  viewer.reset();
  try {
    await library.clear();
  } catch (err) {
    console.warn('[library]', err);
    notify('Saved transcripts could not be removed from this device. Clear this site\'s data in the browser settings.', { sticky: true });
  }
}

// --- wiring --------------------------------------------------------------------------------------

function wire() {
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => show(t.dataset.view)));
  $('signout').addEventListener('click', () => {
    if (recorder.state !== 'idle') return notify('Stop the recording before signing out.');
    auth.signOut();
    show('signin');
  });
  auth.events.addEventListener('signedout', forgetLibrary);
  $('notice-dismiss').addEventListener('click', () => ($('notice').hidden = true));
  $('install-dismiss').addEventListener('click', () => {
    $('install-hint').hidden = true;
    try { localStorage.setItem('ct.installHintDismissed', '1'); } catch { /* ignore */ }
  });

  $('signin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    showSignInError('');
    $('signin-submit').disabled = true;
    try {
      await auth.signIn($('signin-email').value.trim(), $('signin-password').value);
      $('signin-password').value = '';
      show('record');
      viewer.warm();
      pump();
    } catch (err) {
      showSignInError(err.message || 'Sign-in failed.');
    } finally {
      $('signin-submit').disabled = false;
    }
  });

  $('btn-record').addEventListener('click', startRecording);
  $('btn-upload').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', onFileChosen);
  $('import-go').addEventListener('click', startImport);
  $('import-cancel').addEventListener('click', () => { if (!importing) resetImport(); });
  $('btn-stop').addEventListener('click', () => stopRecording('user'));
  $('btn-pause').addEventListener('click', async () => {
    if (recorder.state === 'paused') await recorder.resume();
    else await recorder.pause();
    renderRecorder();
  });

  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || currentView !== 'record' || e.repeat || importing || !$('import-panel').hidden) return;
    if (e.target.closest('input, textarea, select, button, a')) return;
    e.preventDefault();
    if (recorder.state === 'idle') startRecording();
    else if (recorder.state === 'recording' || recorder.state === 'paused') stopRecording('user');
  });

  viewer.init({
    requireSignIn,
    show: () => show('transcripts'),
    isVisible: () => currentView === 'transcripts',
    isRecording: () => recorder.state !== 'idle',
    onDeviceListChanged: renderDeviceList,
  });

  window.addEventListener('online', pump);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pump();
  });
  window.addEventListener('beforeunload', (e) => {
    if (recorder.state !== 'idle' || importing) { // also while the last audio is being saved
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

async function init() {
  wire();
  renderRecorder();
  if (!window.APP_CONFIG?.apiUrl) {
    notify('Missing config.js. Deploy with Terraform, or copy config.example.js to config.js for local use.', { sticky: true });
  }
  let dismissed = false;
  try { dismissed = localStorage.getItem('ct.installHintDismissed') === '1'; } catch { /* ignore */ }
  $('install-hint').hidden = !(isTouchApple() && !isStandalone() && !dismissed);

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  try {
    if (await store.discardInterruptedImports()) notify('A file upload was interrupted while being prepared. Please choose the file again.');
  } catch (err) {
    console.warn('[import cleanup]', err);
  }
  try {
    const recovered = await recoverInterrupted(recorder.id);
    if (recovered.length) notify('A recording that was interrupted has been recovered and will be uploaded.', { sticky: true });
  } catch (err) {
    console.warn('[recover]', err);
  }

  if (auth.isSignedIn()) {
    $('signin-email').value = auth.email();
    show('record');
    viewer.warm();
    pump();
  } else {
    $('signin-email').value = auth.email();
    show('signin');
    library.clear().catch((err) => console.warn('[library]', err)); // nothing may outlive a sign-in
  }
}

init();
