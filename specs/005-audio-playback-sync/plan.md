# Implementation Plan: Audio Playback with Synced Transcript, Search, and Instant Opening

**Branch**: `005-audio-playback-sync` | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/005-audio-playback-sync/spec.md`

## Summary

The transcriber asks the current model for word times (same price), turns them into sentence times, and saves
them in a small file next to each transcript. It also joins each recording's 5-minute pieces into one WAV file,
which a single `<audio>` element plays through a 1-hour link. The slider and search work on sentence times
already in memory, so they never wait for audio. Transcripts are saved on the device and shown from there first,
and the API's 3-second cold start is fixed. Folder names start with the recording's date and time, and a script
upgrades existing recordings. Decisions and measurements are in [research.md](./research.md).

## Technical Context

**Language/Version**: Python 3.13 (Lambda, arm64); JavaScript ES modules, no build step; Terraform

**Primary Dependencies**: Python standard library and the boto3 bundled with Lambda. None added

**Storage**: S3 (existing data bucket, new `timings/` prefix and `recording.wav`); IndexedDB on the device

**Testing**: `unittest` with in-memory fakes; Node for pure JavaScript; headless Chrome for browser storage and
player; manual checks on an iPhone

**Target Platform**: Current Safari on iPhone (browser and home-screen app), and Chrome, Edge and Safari on
computers

**Project Type**: Web application (static frontend and serverless backend)

**Performance Goals**: Saved transcript in 0.2 s; unsaved in 1 s, cold start included; slider updates within
0.1 s; audio starts within 2 s and seeks within 1 s

**Constraints**: Offline reading of saved transcripts; audio links last 1 hour at most; no audio saved on the
device; transcription cost up by no more than 10% (measured: 0%)

**Scale/Scope**: One owner and a few users; recordings up to 3 hours (about 30,000 words, 2,500 sentences, 345 MB)

## Constitution Check

*GATE: passed before Phase 0 and again after Phase 1.*

| Principle | Status | Evidence |
|---|---|---|
| I Spec-driven | ✅ | The spec was amended first where the design narrowed it (FR-022: no audio saved on the device) |
| II Serverless | ✅ | No new services, nothing always on. Provisioned concurrency rejected (R8) |
| III IaC | ✅ | Route, permissions, lifecycle rule, CSP and memory are in Terraform. The one-off rename moves data, not infrastructure |
| IV Secure and private | ✅ | Audio only through a signed-in route and a 1-hour, single-file link. Server builds every path. Saved content is cleared on sign-out. Permissions stay per prefix, and the transcriber gets no right to delete audio |
| V Simplicity | ✅ | No new dependencies. One native audio element instead of custom stitching (R4) |
| VI Testable core | ✅ | Names, WAV joining plan, sentences, alignment, sync and search are pure functions |
| Audio expires automatically | ✅ | 365 days. `recording.wav` is in the same expiring prefix |
| Storage layout is a contract | ✅ | Changes in [contracts/storage-layout.md](./contracts/storage-layout.md); transcript names unchanged |

## Design

### Saving a recording

1. The app uploads pieces as today, now sending the start time, so they land in the dated folder.
2. The transcriber requests word times with each piece. If the provider rejects the request, optional features are
   dropped in this order: vocabulary, speaker labels, word times. The transcript is never lost for any of them.
3. It joins `recording.wav`, then writes the timing file, the transcript, and status "done". A failure in timing
   or joining is logged and leaves a normal transcript; the upgrade command can add the missing pieces later.

### Opening a transcript

1. Show the saved copy, if any. Highlight the list entry without reloading the list.
2. Request `/transcript` with the saved version. Replace the content only if it changed.
3. If audio is available, request its link in the background so Play works on the first tap.

### Player

- Player bar: play/pause, 10-second skips, speed, time, slider, and the previous, current and next sentence.
  It stays visible while the transcript scrolls.
- `sync.js` answers "which sentence is at this time" for playback, dragging, tapping and search alike.
- Transcript text is always inserted as text, never as HTML.

### Infrastructure

| Change | Where |
|---|---|
| Route `GET /transcript/audio` | `infra/api.tf` |
| API: read `audio/*/recording.wav` and `timings/*`; move `timings/*` to and from `trash/`; list `timings/` | `infra/lambda.tf` |
| Transcriber: write `audio/*/recording.wav` (and abort a failed join), read and write `timings/*`, list `audio/` | `infra/lambda.tf` |
| API memory 256 → 1024 MB; pass the retention days to the API | `infra/lambda.tf` |
| `media-src` gains the data bucket host | `infra/frontend.tf` |
| Old versions of `timings/` expire after 90 days | `infra/storage.tf` |

## Project Structure

### Documentation (this feature)

```text
specs/005-audio-playback-sync/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── api.yaml
│   ├── storage-layout.md
│   └── upgrade-command.md
├── checklists/requirements.md
└── tasks.md              # created by /speckit-tasks
```

### Source Code (repository root)

```text
backend/src/
├── core.py               # changed: folder names, request building
├── timing.py             # new: words → sentences, matching to text, offsets
├── wav.py                # new: header and join plan
├── api.py                # changed: /transcript, /transcript/audio, delete/restore, load at startup
└── transcriber.py        # changed: word times, join, timing file, add-timings, no-rebill guard
backend/tests/            # new: test_timing.py, test_wav.py; extended: api, core, transcriber, trash, fakes

frontend/
├── library.js            # new: transcripts saved on the device
├── sync.js               # new: time ↔ sentence, search (pure)
├── player.js             # new: audio element, link renewal, lock screen
├── viewer.js             # new: transcript view, moved out of app.js
├── app.js, api.js, auth.js, recorder.js, importer.js, index.html, styles.css, sw.js   # changed
└── tests/                # new: sync.test.mjs, library and player browser tests

scripts/upgrade-recordings.sh, scripts/upgrade_recordings.py    # new
infra/                    # changed as listed above
```

**Structure Decision**: Keep the existing `backend/`, `frontend/`, `infra/` layout. The transcript viewer moves
out of `app.js` (about 670 lines) because the player and search would otherwise double it.

## Delivery Order

Each step can be deployed by itself and leaves the app working.

1. **Instant opening** (US3) and the cold-start fix. Useful at once and independent of audio.
2. **Dated folders** (US4). Early, so fewer recordings need renaming.
3. **Word times and joining** in the transcriber, then the upgrade command.
   **Gate**: quickstart scenario 1 on a real recording. If it fails SC-003, stop and bring the options back.
4. **Player and sync** (US1), then **search** (US2).
5. **Listening controls** (US5).

Old app versions keep working throughout: the new request fields are optional, and `/transcript` still returns
`text`.

## Risks

| Risk | Handling |
|---|---|
| Word times less accurate on real, noisy conversations | Gate at step 3; an equally priced alternative model is one command away |
| Lock-screen resume fails after a long pause on iPhone | Platform limitation (R12). Position is saved; test and document |
| Cold start still over 1 s | Measure after step 1; SnapStart is the fallback |
| Playback uses about 115 MB of mobile data per hour | Only what is played is loaded. Compression is a possible later feature |

## Complexity Tracking

No constitution violations to justify.
