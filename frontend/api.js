// Authenticated client for the HTTP API (contracts/api.openapi.yaml) and direct-to-S3 part uploads.
import { getIdToken } from './auth.js';
import { MAX_SECONDS } from './recorder.js';

const CALL_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 15 * 60_000; // a 10 MB part on a very slow connection

const base = () => (window.APP_CONFIG?.apiUrl || '').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(status, message, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function call(method, path, body, retried = false) {
  const token = await getIdToken({ force: retried });
  const resp = await fetch(base() + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS), // a request that hangs must not block the upload queue
  });
  if (resp.status === 401 && !retried) return call(method, path, body, true);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new ApiError(resp.status, data.error || `Request failed (${resp.status})`, data);
  return { status: resp.status, data };
}

/** Recordings marked `layout: 2` go to a folder named after their start time (spec 005). Older ones that are
 *  still waiting to upload keep the old folder, so a recording is never split across two. */
export const presignPart = (rec, index) =>
  call('POST', '/uploads', {
    recordingId: rec.id,
    index,
    contentType: 'audio/wav',
    ...(rec.layout === 2 ? { startedAt: rec.startedAt, tzOffsetMinutes: rec.tzOffsetMinutes } : {}),
  }).then((r) => r.data);

export const completeRecording = (rec) =>
  call('POST', `/recordings/${rec.id}/complete`, {
    startedAt: rec.startedAt,
    tzOffsetMinutes: rec.tzOffsetMinutes,
    durationSeconds: Math.min(rec.durationSeconds, MAX_SECONDS), // the last moment can run a little past the limit
    partCount: rec.partCount,
    ...(rec.title ? { title: rec.title } : {}),
    ...(rec.sourceName ? { sourceName: rec.sourceName } : {}),
  });

export const getStatus = (id) => call('GET', `/recordings/${id}`).then((r) => r.data);
export const listMonths = () => call('GET', '/transcripts/months').then((r) => r.data.months);
export const listTranscripts = (month) =>
  call('GET', `/transcripts?month=${encodeURIComponent(month)}`).then((r) => r.data.items);
export const deleteTranscript = (key) => call('POST', '/transcripts/delete', { key }).then((r) => r.data);
export const listDeleted = () => call('GET', '/transcripts/deleted').then((r) => r.data.items);
export const restoreTranscript = (key) => call('POST', '/transcripts/restore', { key }).then((r) => r.data);
/** { key, version, text, timing, audio }, or { notModified: true } if `version` is still current. */
export const getTranscript = (key, version) =>
  call('GET', `/transcript?key=${encodeURIComponent(key)}${version ? `&version=${encodeURIComponent(version)}` : ''}`)
    .then((r) => r.data);
/** { url, expiresAt }: a temporary link to a transcript's audio. */
export const getAudioLink = (key) =>
  call('GET', `/transcript/audio?key=${encodeURIComponent(key)}`).then((r) => r.data);

/** POST one WAV part straight to S3 with a presigned POST (fields first, then the file). */
export async function uploadPart(rec, part) {
  const post = await presignPart(rec, part.index);
  const form = new FormData();
  for (const [k, v] of Object.entries(post.fields)) form.append(k, v);
  form.append('file', new Blob([part.data], { type: 'audio/wav' }), `part-${String(part.index).padStart(3, '0')}.wav`);
  const resp = await fetch(post.url, { method: 'POST', body: form, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    const code = (text.match(/<Code>([^<]+)<\/Code>/) || [])[1] || '';
    throw new ApiError(resp.status, `Upload failed (${resp.status}${code ? ` ${code}` : ''})`);
  }
}
