# Tasks: Audio Playback with Synced Transcript, Search, and Instant Opening

**Input**: Design documents from `/specs/005-audio-playback-sync/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Included. Constitution VI requires offline unit tests for core logic.

**Order**: Phases follow the plan's delivery order, so US3 and US4 come before US1 and US2. Story labels match
the spec.

## Phase 1: Setup

- [X] T001 Extend the in-memory S3 fake with multipart upload, `upload_part_copy` with byte ranges, presigned GET, sizes and ETags in `backend/tests/fakes.py`
- [X] T002 [P] Make the headless Chrome runner accept several test pages in `frontend/tests/run-browser-test.mjs`

## Phase 2: Foundational (blocks all stories)

- [X] T003 Add folder names to `backend/src/core.py`: `recording_folder` (`YYYY-MM-DD_HH-MM-SS_<recordingId>`), candidate folders for a transcript (dated first, then `<recordingId>`), and key builders and parsers that accept both, with tests in `backend/tests/test_core.py`
- [X] T004 Add timing and trash-timing key helpers (`timings/YYYY-MM/<name>.json` ↔ `trash/timings/…`) to `backend/src/core.py`, with tests in `backend/tests/test_core.py`

## Phase 3: User Story 3 - Open transcripts instantly (P1)

**Goal**: Saved transcripts appear at once, even offline; the first request is no longer slow.

**Independent Test**: Quickstart scenarios 5, 6, 7 and 8.

- [X] T005 [US3] Return `version`, `timing` and `audio` from `GET /transcript`, and `notModified` when `version` matches, in `backend/src/api.py`, with tests in `backend/tests/test_api.py`
- [X] T006 [US3] Load boto3 and create the S3 client while the module loads (only in Lambda, so tests need no SDK) in `backend/src/api.py`
- [X] T007 [P] [US3] Raise the API function to 1024 MB and pass `AUDIO_RETENTION_DAYS` in `infra/lambda.tf`
- [X] T008 [P] [US3] Create the `ct-library` IndexedDB module (`transcripts`, `lists`, `positions`; clear; writes ignored after a clear) in `frontend/library.js`
- [X] T009 [P] [US3] Emit a signed-out event from every sign-out path in `frontend/auth.js`
- [X] T010 [US3] Move the transcript list and viewer out of `frontend/app.js` into `frontend/viewer.js`, with no behavior change
- [X] T011 [US3] Show saved lists and transcripts first, then check with `version`; keep the reading position; handle 404 and offline; don't reload the list on open (FR-020); prefetch the five newest; in `frontend/viewer.js` and `frontend/api.js`
- [X] T012 [US3] Clear the library, the screen and in-flight requests on sign-out, and at startup when signed out, leaving the recording queue untouched, in `frontend/app.js`
- [X] T013 [US3] Add the new modules to the offline shell and raise its version in `frontend/sw.js`
- [X] T014 [US3] Browser test for saving, clearing, late writes and an untouched recording queue in `frontend/tests/library.test.html`

## Phase 4: User Story 4 - Recognize recordings by folder name (P2)

**Goal**: New folders start with the recording's local date and time.

**Independent Test**: Quickstart scenario 13.

- [X] T015 [US4] Accept `startedAt` and `tzOffsetMinutes` in `POST /uploads` (both or neither; only one → 400) and find either folder in `POST /recordings/{id}/complete`, in `backend/src/core.py` and `backend/src/api.py`, with tests in `backend/tests/test_api.py`
- [X] T016 [US4] Use the manifest's folder for `work/` and never transcribe again a recording with no status whose transcript exists, in `backend/src/transcriber.py`, with tests in `backend/tests/test_transcriber.py`
- [X] T017 [US4] Clear both folder names on delete and move timings to and from trash in `backend/src/api.py`, with tests in `backend/tests/test_titles_and_trash.py`
- [X] T018 [US4] Mark new recordings `layout: 2` in `frontend/recorder.js` and `frontend/importer.js`, and send the start time with their uploads in `frontend/api.js` and `frontend/app.js`

## Phase 5: Word times, joining, and the upgrade command (blocks US1 and the audio part of US2)

- [X] T019 [P] Build sentences from words, match them to the body, and estimate when times are missing (rules in research R2; offsets in UTF-16 units) in `backend/src/timing.py`, with tests in `backend/tests/test_timing.py`
- [X] T020 [P] Build the WAV header and the join plan (5 MB minimum for every part but the last, silence for missing pieces) in `backend/src/wav.py`, with tests in `backend/tests/test_wav.py`
- [X] T021 Request word times, with the fallback order vocabulary → speaker labels → word times, and use measured piece lengths for speaker timestamps, in `backend/src/core.py` and `backend/src/transcriber.py`, with tests in `backend/tests/test_transcriber.py`
- [X] T022 Write the timing file and join `recording.wav`; a failure in either never fails the transcript; in `backend/src/transcriber.py`, with tests in `backend/tests/test_transcriber.py`
- [X] T023 Add the `add-timings` action, which never changes the transcript, in `backend/src/transcriber.py`, with tests in `backend/tests/test_transcriber.py`
- [X] T024 Write the upgrade command from `contracts/upgrade-command.md` in `scripts/upgrade-recordings.sh` and `scripts/upgrade_recordings.py`, with tests in `backend/tests/test_upgrade.py`
- [X] T025 Add permissions, the timings lifecycle rule and the route in `infra/lambda.tf`, `infra/storage.tf` and `infra/api.tf`
- [X] T026 **Gate**: check sentence times against the audio of a real recording (SC-003: within 1 s for 95%) and record the result in `specs/005-audio-playback-sync/research.md`

## Phase 6: User Story 1 - Play a recording and follow the transcript (P1)

**Goal**: One continuous track, with the current sentence highlighted and shown while dragging.

**Independent Test**: Quickstart scenarios 2, 3, 10 and 11.

- [X] T027 [US1] Add `GET /transcript/audio` (1-hour link, one file, `no-store`, 404 without audio) in `backend/src/api.py`, with tests in `backend/tests/test_api.py`
- [X] T028 [P] [US1] Allow the data bucket in `media-src` in `infra/frontend.tf`
- [X] T029 [P] [US1] Find the sentence at a time, its neighbors and silences, by binary search, in `frontend/sync.js`, with tests in `frontend/tests/sync.test.mjs`
- [X] T030 [US1] Create the player (one audio element, link renewal, retry after errors, named gaps) in `frontend/player.js`
- [X] T031 [US1] Add the player bar, three-sentence preview, tappable timed sentences, highlight, Follow, and the expired and no-timestamp messages in `frontend/viewer.js`, `frontend/index.html` and `frontend/styles.css`
- [X] T032 [US1] Stop playback when recording starts and disable Play while recording in `frontend/app.js`
- [X] T033 [US1] Browser test for play, drag, release, tap and link renewal in `frontend/tests/app-flow.mjs`, against the real page and a fake API

## Phase 7: User Story 2 - Search and jump to the audio (P1)

**Goal**: Find a word and hear it.

**Independent Test**: Quickstart scenario 4.

- [X] T034 [P] [US2] Case-insensitive phrase search with matches mapped to sentences in `frontend/sync.js`, with tests in `frontend/tests/sync.test.mjs`
- [X] T035 [US2] Add the search box, count, next/previous, highlights, slider marks and "No matches" in `frontend/viewer.js`, `frontend/index.html` and `frontend/styles.css`

## Phase 8: User Story 5 - Comfortable listening controls (P3)

**Goal**: Skip, speed, lock screen, resume, keyboard.

**Independent Test**: Quickstart scenario 9.

- [X] T036 [US5] Add 10-second skips, 0.75x to 2x speed, lock-screen controls and saved positions in `frontend/player.js` and `frontend/viewer.js`
- [X] T037 [US5] Add keyboard shortcuts and screen-reader labels in `frontend/viewer.js` and `frontend/index.html`

## Phase 9: Polish

- [X] T038 [P] Update the living contracts in `specs/001-record-transcribe-pwa/contracts/` and the costs, storage and usage sections of `README.md`
- [X] T039 Run all offline checks in `specs/005-audio-playback-sync/quickstart.md` section 1 and a Terraform plan
- [X] T040 Deploy and run the upgrade command (`specs/005-audio-playback-sync/quickstart.md` section 2). **Needs the owner's go-ahead**
- [ ] T041 Measure the cold start (done, see research R8) and run the phone scenarios in `specs/005-audio-playback-sync/quickstart.md` sections 3 and 4

## Dependencies

- Phase 2 blocks everything. US3 and US4 are then independent of each other.
- Phase 5 needs T003, T004 and T016. T026 gates US1.
- US1 needs T010 and phase 5. US2 needs T031 for the audio jump. US5 needs T030.

## Parallel Examples

- US3: T007, T008 and T009 together.
- Phase 5: T019 and T020 together.
- US1: T028 and T029 together.

## Implementation Strategy

US3 alone is the smallest useful release. Each later phase can be deployed by itself and leaves the app working.

## Phase 10: Recording safety (added 2026-12-15 at the owner's request)

- [X] T042 Failure tests for recording: connection lost, server errors, crash, second tab, failed saves, lost browser storage, expired session, 3-hour limit, in `frontend/tests/recording-safety.mjs`
- [X] T043 Fix what they found: never drop unsaved audio, reopen storage, lock a running recording against other tabs, finish parts left in pieces, don't let one refused recording block the rest, in `frontend/recorder.js`, `frontend/store.js`, `frontend/app.js` and `frontend/api.js`
- [X] T044 Write the transcript before the playback extras in `backend/src/transcriber.py`
- [X] T045 Deploy T043 and T044, and send a test recording through the live system
