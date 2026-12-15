# Feature Specification: Audio Playback with Synced Transcript, Search, and Instant Opening

**Feature Branch**: `005-audio-playback-sync`

**Created**: 2026-12-15

**Status**: Draft

**Builds on**: [001](../001-record-transcribe-pwa/spec.md), [002](../002-openrouter-transcription/spec.md),
[003](../003-upload-audio-file/spec.md), [004](../004-transcript-delete-and-titles/spec.md).

**Input**: User description: "Add the date and time to the recording folder name, so we know which day's data
it is. Be able to open and play the audio on the website and on the phone, with timestamps, and show the
transcript for about the past 5 seconds to the next 5 seconds, or one sentence each side. Wherever I move the
slider, I should see what is being said at that moment. Search for a word in the full transcript and go to
that part of the recording. The slider should be smooth and fast. Opening a transcript takes a few seconds
today: check how it works, and store transcripts securely on the phone so that going back and forth doesn't
load from S3 every time."

## Current Behavior (checked 2026-12-15)

| Area | Today | Consequence |
|---|---|---|
| Recording folders | Named with a random ID only. Transcripts already have the date and time in their names. | A folder's date can't be seen without opening it. The file dates shown in storage are upload times, not recording times. |
| Playback | None. Audio can only be downloaded from storage, in 5-minute pieces. | The owner can't check a transcript against the audio. |
| Timestamps | The transcript is plain text. No times are requested or saved unless speaker labels are on, and they are off. | Syncing text to audio needs new data. Existing transcripts don't have it. |
| Audio lifetime | Deleted after 30 days; changed to 1 year on 2026-12-15. | Playback is only possible while the audio exists. |
| Opening a transcript | Downloaded again every time; nothing is kept on the device. Each open also reloads the whole month list. | Going back and forth repeats the wait, and nothing can be read offline. |
| Cause of the delay | Over the last 30 days, 13 of 96 requests reached an idle server and took about 2.9 s each. The other 83 typically took under 0.1 s. | The few-second wait is mostly server wake-up time, not download time. |

## Clarifications

### Session 2026-12-15

- Q: How long should audio be kept, now that it can be played? → A: 1 year (365 days). Applied to storage on
  2026-12-15, ahead of the rest of this feature; it was 30 days before.
- Q: Does the current transcription model support timestamps, or is another model needed? → A: It does; keep
  it. Tested 2026-12-15 on 4 min 52 s of computer-generated speech with known sentence times:
  `microsoft/mai-transcribe-2` returned a time for every word, at its normal price. Sentence starts were off
  by 0.12 s typically and 0.23 s at most (66 of 69 sentences could be compared automatically). It returns the
  whole piece as a single segment, so sentence times have to be worked out from the word times.

| Model tested | Price per hour of audio | Typical error | Largest error |
|---|---|---|---|
| **`microsoft/mai-transcribe-2`** (current, kept) | US$0.10 | 0.12 s | 0.23 s |
| `microsoft/mai-transcribe-2.5` | US$0.10 | 0.07 s | 0.22 s |
| `cohere/transcribe-2` | US$0.09 | 0.07 s | 0.84 s |
| `x-ai/grok-stt-2.0` | US$0.10 | 0.10 s | 0.26 s |

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Play a recording and follow the transcript (Priority: P1)

The owner opens a transcript on the phone or computer and presses **Play**. The whole recording plays as one
continuous track. The sentence being spoken is highlighted, with the sentence before and after it visible.
When the owner drags the slider, the time and the sentences at that point update immediately under their
finger, so they can find a moment by reading. Audio continues from where they let go.

**Why this priority**: This is the core request. Hearing what was really said is the only way to check a
doubtful transcript.

**Independent Test**: Make a 12-minute recording with a known phrase at about 7:30. Drag the slider until the
phrase appears, let go, and confirm the phrase is heard and highlighted. Repeat on an iPhone and a computer.

**Acceptance Scenarios**:

1. **Given** a transcript whose audio is available, **When** the owner presses Play, **Then** audio plays and
   the player shows the current time and the total length.
2. **Given** audio is playing, **When** the speaker moves to the next sentence, **Then** the highlight moves
   with them, and the previous, current and next sentences are visible.
3. **Given** the owner is dragging the slider, **When** it passes over any moment, **Then** the time and the
   previous, current and next sentences for that moment are shown without waiting for audio to load.
4. **Given** the owner releases the slider, **When** audio resumes, **Then** it starts at the released
   position. If playback was paused before dragging, it stays paused.
5. **Given** a recording longer than 5 minutes, **When** playback crosses from one stored piece to the next,
   **Then** it continues by itself with no noticeable gap, and the time does not restart.
6. **Given** the full transcript is on screen, **When** the owner taps a sentence, **Then** audio plays from
   the start of that sentence.
7. **Given** the owner has scrolled away from the current sentence, **When** playback continues, **Then** the
   page does not pull them back. A **Follow** control returns to the current sentence.
8. **Given** the moment shown is silence between sentences, **When** it is displayed, **Then** the nearest
   previous and next sentences are shown and nothing is highlighted as being spoken.

---

### User Story 2 - Search a transcript and jump to the audio (Priority: P1)

The owner types a word or phrase in the open transcript. Every match is highlighted, with a count such as
"3 of 12", and marked on the slider. Choosing a match, or stepping with **Next** and **Previous**, scrolls to
it and moves the audio to that sentence.

**Why this priority**: In a long recording, search is the fastest way to reach a moment.

**Independent Test**: In a 20-minute recording where a word is said three times, search for it, step through
all three matches, and confirm the word is heard shortly after pressing Play at each one.

**Acceptance Scenarios**:

1. **Given** an open transcript, **When** the owner types a word, **Then** all matches are highlighted and
   counted as they type, regardless of upper or lower case.
2. **Given** matches exist, **When** the owner selects one, **Then** the text scrolls to it and the audio
   position moves to the start of its sentence, keeping the current playing or paused state.
3. **Given** matches exist, **When** the owner looks at the slider, **Then** it shows where they fall in the
   recording.
4. **Given** no match, **When** the search runs, **Then** "No matches" is shown and the audio is unaffected.
5. **Given** the audio has expired or the transcript has no timestamps, **When** the owner searches, **Then**
   matches are still highlighted and scrolled to, without moving any audio.

---

### User Story 3 - Open transcripts instantly (Priority: P1)

A transcript opened before on this device appears immediately, even offline. The app checks for changes in
the background. Going back and forth between transcripts never repeats the wait.

**Why this priority**: The delay affects every use of the archive, and the improvement does not depend on
audio or timestamps.

**Independent Test**: Open five transcripts and return to each: all appear immediately. Turn on airplane mode
and confirm they still open. Sign out and confirm none of their content remains on the device.

**Acceptance Scenarios**:

1. **Given** a transcript opened before on this device, **When** it is opened again, **Then** it appears
   immediately, without waiting for the network.
2. **Given** the Transcripts tab was loaded before, **When** it is opened, **Then** the last known list
   appears immediately and is then refreshed.
3. **Given** a saved transcript has changed, **When** it is opened, **Then** the saved copy appears first and
   is replaced by the new version without losing the reading position.
4. **Given** a transcript was deleted on another device, **When** this device next checks, **Then** the saved
   copy is removed and the owner is told that it was deleted.
5. **Given** the device is offline, **When** the owner opens a saved transcript, **Then** it is readable. A
   transcript that isn't saved shows a clear "not available offline" message.
6. **Given** the owner signs out or the session expires, **When** that happens, **Then** all saved
   transcripts, lists and timestamps are removed from the device and playback stops. Recordings that have not finished
   uploading are kept.
7. **Given** a transcript never opened on this device, **When** it is opened after the app has been idle,
   **Then** it appears within the time in SC-005.

---

### User Story 4 - Recognize recordings by folder name (Priority: P2)

In storage, each recording's folder name starts with the recording's local start date and time, followed by
its ID, for example `2026-11-11_14-30-05_3f2c9a1b-1234-4abc-8def-0123456789ab`. Folders therefore sort by
date, and match the start of their transcript's file name.

**Why this priority**: Useful when browsing storage directly, but needed less often once audio plays in the
app.

**Independent Test**: Make a recording and upload an older audio file. Confirm that each new folder starts
with the same date and time as its transcript, and that the folders list in date order.

**Acceptance Scenarios**:

1. **Given** a new recording, **When** its audio is stored, **Then** its folder name starts with the local
   start date and time, in the same format as its transcript's file name.
2. **Given** an uploaded file, **When** it is stored, **Then** its folder uses the recording date and time
   shown in the app, not the upload time.
3. **Given** recordings stored under the old naming, **When** the one-off rename is run, **Then** each folder
   gets its dated name, its contents are unchanged, and nothing is transcribed or billed again.
4. **Given** a recording not yet renamed, **When** it is played, retried or deleted, **Then** it works as
   before.

---

### User Story 5 - Comfortable listening controls (Priority: P3)

The owner can skip back or forward 10 seconds, change the speed, control playback from the phone's lock
screen, and return later to where they stopped.

**Why this priority**: Suggested additions. They make long recordings much easier to use, but the feature
works without them.

**Independent Test**: Play a recording at 1.5x, lock the phone, pause and resume from the lock screen, close
the app, reopen the transcript and confirm that it offers the last position.

**Acceptance Scenarios**:

1. **Given** audio is loaded, **When** the owner uses skip, **Then** the position moves 10 seconds back or
   forward, stopping at the start or end of the recording.
2. **Given** audio is playing, **When** the owner picks a speed from 0.75x to 2x, **Then** it applies
   immediately, voices keep their normal pitch and the text stays in sync.
3. **Given** audio is playing on the phone, **When** the screen locks, **Then** audio continues, and play,
   pause and skip are available on the lock screen.
4. **Given** playback stopped partway, **When** the transcript is reopened on the same device, **Then** the
   player starts at the last position.
5. **Given** the app is used on a computer, **When** the owner uses the keyboard, **Then** play/pause, skip
   and search are available without a mouse.

---

### Edge Cases

- **Audio expired**: the transcript opens normally, the player is replaced by "Audio was removed on <date>",
  and search still works on the text.
- **Audio exists but the transcript has no timestamps** (all recordings made before this feature): audio
  plays and the slider works. The app explains that the text can't follow along until timestamps are added
  (FR-014).
- **The transcription model returns no timestamps for some or all pieces**: the transcript is still saved.
  Positions in those pieces are estimated and marked "approximate".
- **No speech detected**: audio plays and no sentences are shown.
- **Very long sentence**: only the part around the current moment is shown in the preview; the full sentence
  stays in the transcript.
- **Connection lost while playing**: playback continues through what has loaded, then pauses with a message.
  The position is kept, and playback can resume when the connection returns.
- **One stored piece is missing or unreadable**: the player says which time range is unavailable and can play
  the rest.
- **A recording is started while audio is playing**: playback stops first, so it is not recorded.
- **A phone call or another app interrupts**: playback pauses and keeps its position.
- **A different transcript is opened while audio is playing**: the first one stops.
- **Deleted transcripts**: deleting still removes the audio immediately (004). Deleted and restored
  transcripts can be read and searched, but not played.
- **The phone clears the app's storage by itself**: content is downloaded again when needed, with no error.
- **A recording is in progress or waiting to upload when the app is updated**: it still uploads and is
  transcribed normally.
- **Two recordings start in the same second**: the ID in the folder name keeps them separate.
- **Daylight saving or travel**: folder names use the recording device's local time at the start, as
  transcript names do.

## Requirements *(mandatory)*

### Functional Requirements

**Playback and sync**

- **FR-001**: Users MUST be able to play a recording's audio from its transcript, on the website and in the
  installed phone app, with play, pause, a slider, the current time and the total length.
- **FR-002**: A recording MUST play as one continuous timeline, regardless of how many pieces it is stored in.
- **FR-003**: During playback and dragging, the system MUST show the sentence at the current position plus the
  one before and the one after, and highlight the current one.
- **FR-004**: The text shown while dragging MUST NOT depend on audio having loaded.
- **FR-005**: Users MUST be able to start playback from any sentence by selecting it. Sentences MUST show
  their time from the start of the recording.
- **FR-006**: Playback MUST start without first downloading the whole recording.
- **FR-007**: The player MUST provide 10-second skips, speeds from 0.75x to 2x, lock-screen controls where the
  device supports them, and resume from the last position on the same device.
- **FR-008**: The player MUST be usable by keyboard and screen reader, and its controls MUST be comfortable to
  use by touch on a phone.

**Audio access and lifetime**

- **FR-009**: Audio MUST be available only to signed-in users. Any temporary access given to a device MUST be
  limited to the requested recording and expire within 1 hour. Long playback MUST continue past that limit
  without the user doing anything.
- **FR-010**: The app MUST show when a recording's audio will be removed, and say so clearly once it is gone.
- **FR-011**: Audio MUST be kept for 1 year (365 days) and then be removed automatically. This MUST also apply to audio
  already stored when the change is made. Deleting a transcript still removes its audio immediately (004).

**Timestamps**

- **FR-012**: Every new transcript MUST be saved with start and end times for each sentence or short phrase,
  measured from the start of the recording, whether or not speaker labels are on.
- **FR-013**: Timestamps MUST be kept for as long as the transcript, including through delete and restore. A
  failure to obtain them MUST NOT prevent the transcript from being saved.
- **FR-014**: A one-off command MUST add timestamps to existing recordings whose audio still exists. It MUST
  state the expected cost before starting, and MUST NOT change the existing transcript's text, title or
  summary.
- **FR-015**: Copy, Share and Download MUST keep producing the same plain-text transcript as today.

**Search**

- **FR-016**: Users MUST be able to search the open transcript for a word or phrase, ignoring case, and see
  all matches highlighted with a count and next/previous controls.
- **FR-017**: Selecting a match MUST scroll to it and move the audio to the start of its sentence. Matches
  MUST be marked on the slider.
- **FR-018**: Search MUST work offline on saved transcripts, and on transcripts without audio or timestamps.

**Fast opening and on-device storage**

- **FR-019**: Transcripts, their timestamps and the transcript lists MUST be saved on the device when viewed,
  shown from there on later visits, and checked for changes in the background.
- **FR-020**: Opening a transcript MUST NOT reload the month list.
- **FR-021**: Saved content MUST be readable only through the app while signed in, and MUST be removed on
  sign-out or session expiry. Removal MUST NOT affect recordings that have not finished uploading.
- **FR-022**: Audio MUST NOT be saved on the device; it is streamed while playing. *(Amended 2026-12-15 during
  planning: audio is the largest and most sensitive content, and must not compete with recordings waiting to
  upload.)*
- **FR-023**: Deleting a transcript MUST remove its saved copy and timestamps from the device
  immediately. Other devices MUST remove theirs the next time they check.
- **FR-024**: The first opening of a transcript MUST NOT suffer the current multi-second wait after the app
  has been idle (SC-005).

**Folder names**

- **FR-025**: The folder of each new recording MUST be named `YYYY-MM-DD_HH-MM-SS_<recording ID>`, using the
  recording's local start time. The folder holding its per-piece results MUST use the same name.
- **FR-026**: A one-off command MUST rename existing folders to this format. It MUST be safe to run twice, MUST
  NOT trigger transcription, and MUST NOT remove an original until its copy is verified. Renaming may restart
  a recording's 1 year but MUST NOT shorten them.
- **FR-027**: Playing, retrying and deleting MUST work for both old and new folder names.

### Key Entities

- **Recording**: one conversation, identified by its ID. Has a local start time, a length, an audio removal
  date, and one or more audio pieces in order.
- **Transcript**: the saved text, title and summary. Belongs to one recording and outlives its audio.
- **Timed sentence**: a sentence or short phrase with its start and end time, its speaker if known, and
  whether the time is exact or approximate. Belongs to one transcript.
- **Saved copy**: a transcript or list kept on one device, with what is needed to tell whether it
  is out of date. Never the only copy.
- **Playback position**: the last position in a recording on one device.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a typical 4G or home connection, audio starts within 2 seconds of pressing Play and within 1
  second of releasing the slider, for 95% of attempts.
- **SC-002**: While dragging through a 3-hour recording on a 3-year-old phone, the displayed time and text
  keep up with the finger with no visible stutter (updates within 0.1 second).
- **SC-003**: In recordings with exact timestamps, the highlighted sentence matches what is heard to within 1
  second, for at least 95% of sentences checked across a 20-minute recording.
- **SC-004**: A transcript opened before on the device appears within 0.2 seconds, online or offline.
- **SC-005**: A transcript not yet on the device appears within 1 second for 95% of openings, including the
  first after the app has been idle for an hour (about 3 seconds today).
- **SC-006**: Search results in a 3-hour transcript appear within 0.3 seconds of typing.
- **SC-007**: The owner can find and hear a known phrase in a 1-hour recording in under 15 seconds.
- **SC-008**: 100% of new recordings can be dated and matched to their transcript from the folder name alone.
- **SC-009**: After sign-out, no transcript text, timestamps or downloaded audio remain on the device, and no
  recording waiting to upload is lost.
- **SC-010**: Adding timestamps raises the transcription cost of a new recording by no more than 10% (today
  about US$0.10 per hour of audio).

## Assumptions

- **Sentence-level timing is enough.** Highlighting each word is not required. Three sentences normally cover
  more than the requested 5 seconds each side.
- **Timestamps are proven on clean speech only.** The test used one clear computer voice. Background noise,
  several speakers and people talking over each other are untested. The full custom vocabulary and speaker
  labels were tested and don't affect the times. SC-003 must be checked on a real recording before the player is
  built.
- **Existing recordings**: as of 2026-12-15, 4 of 8 transcripts still have audio (about 37 minutes in total).
  Adding timestamps means transcribing them again, at about US$0.06 in total. The other 4 can be read and
  searched but never played.
- Keeping audio for 1 year costs about US$0.06 in storage per hour of audio, including the joined
  copy used for playback.
- "Securely" means that content is private to the app on the device, is removed on sign-out, and relies on the
  phone's or computer's own passcode and encryption. A separate app passcode is not included.
- Saved transcripts have no fixed limit, because their size is negligible. Audio needs a
  connection; offline listening is not included.
- Audio and transcripts remain shared by all users of the deployment, as in 004. Playback positions are kept
  per device.

## Out of Scope

- Searching across all transcripts at once. This is a natural next feature.
- Editing the transcript, or correcting text while listening.
- Word-by-word highlighting, waveform display, trimming, and exporting audio clips.
- Sharing audio with people who can't sign in.

## Dependencies

- **Constitution**: no amendment needed. Audio still "expires automatically", after 1 year.
- **Earlier specs**: the 30-day audio lifetime (001), the plain-text transcript format (001, 002), and
  immediate audio removal on delete (004). All stay in force, except that FR-011 changes 30 days to 1 year.
