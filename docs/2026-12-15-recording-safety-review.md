# Review: recording safety and the playback release

| | |
|---|---|
| **Date** | 2026-12-15 |
| **Scope** | Feature [005](../specs/005-audio-playback-sync/spec.md) (playback, search, fast opening) and the recording path it touches |
| **Known data loss** | None. Every problem was found by testing or reading code, not by a lost recording |
| **Status** | Resolved. 005 and the recording fixes were both deployed on 2026-12-15. See [open items](#open-items) |

This review is about the system and the process, not about people.

## Summary

Feature 005 was deployed after careful testing of playback, but with only one short recording test. When the owner
asked whether a recording could ever be lost, we tested failures on purpose. The live code failed 8 of 13 recording
tests. The worst problems could drop audio or leave a recording stuck. Nearly all of these weaknesses are older than 005; the
release didn't cause them, but it shipped without looking for them. With the fixes, all 13 tests pass. The fixes went
live the same day, and a test recording through the live system came back complete.

**Root cause behind most of them:** the code handled the failures we had thought of (no internet, server errors,
a crash) and assumed that everything on the device always works: saving, storage, a single tab, a valid sign-in.

## How the problems were found

1. **Read the recording path** from microphone to transcript, asking at each step: if this fails, where is the audio?
2. **Wrote the failure tests before fixing anything**, in
   [recording-safety.mjs](../frontend/tests/recording-safety.mjs). They run the real app in Chrome with a fake
   microphone, against a server that can misbehave. They count the audio that arrives, second by second.
3. **Ran them on the unfixed code** to see which suspicions were real. The final tests were later run again on a
   copy of the live site's files, which gave the "before" results below.
4. **Fixed the code, then ran the whole browser suite twice** to catch tests that only sometimes fail.
5. **Sent a synthetic two-part recording through the live system**, before and again after deploying the fixes. Each
   was transcribed in 6 seconds, the joined audio was identical to the upload, and its files were then removed.

| Recording test | Before the fixes | After |
|---|---|---|
| Normal, with pause and resume | Pass | Pass |
| No internet | Pass | Pass |
| Server errors | Pass | Pass |
| App crashes while recording | Pass | Pass |
| Waiting recording from the previous app version | Pass | Pass |
| Saving fails during a recording (R1) | **Fail** | Pass |
| Saving fails at Stop (R1) | **Fail** | Pass |
| Browser loses its storage connection (R2) | **Fail** | Pass |
| App opened in a second tab (R3) | **Fail** | Pass |
| Sign-in expires while recording (R4) | **Fail** | Pass |
| Record tapped twice (R5) | **Fail** | Pass |
| Server refuses one recording (R6) | **Fail** | Pass |
| 3-hour limit (R7) | **Fail** | Pass |

## Recording problems

Severity: **High** = audio can be lost or a recording can't be finished. **Medium** = audio is safe but stuck or
delayed. **Low** = confusing, nothing lost.

### R1. A failed save dropped audio, and Stop could hang (High)

- **What happened:** if the device couldn't save (for example, storage was full), that piece of audio, up to 10
  seconds, was gone. If it happened at Stop, the app stayed on "Saving…".
- **Cause:** the recorder cleared the audio from memory before knowing that it had been saved, and only reported
  the error. Stop had no way to continue after a failed save.
- **Fix:** audio stays in memory and the save is repeated until it works. Uploading finished parts frees space
  meanwhile. The app tells the owner to keep it open. ([recorder.js](../frontend/recorder.js), `_untilSaved`)

### R2. A lost storage connection was never reopened (High)

- **What happened:** once the browser dropped its connection to the local database, every later save failed and
  Stop hung.
- **Cause:** the app kept using the same dead connection.
- **Fix:** reopen it and repeat the operation. ([store.js](../frontend/store.js), `begin`)

### R3. A second tab took over a running recording (High)

- **What happened:** opening the app again while recording ended the recording early on the server.
- **Cause:** at startup, the app treats any unfinished recording as crashed. It couldn't tell a crash from a
  recording still running in another tab.
- **Fix:** a running recording holds a browser lock, which is freed if its tab dies. Recovery skips locked
  recordings. ([recorder.js](../frontend/recorder.js), `holdLock`, `recoverInterrupted`)

### R4. An expired sign-in left the recording waiting silently (Medium)

- **What happened:** after Stop, the recording showed "Uploading" but nothing was sent, and nothing said why.
- **Cause:** the app correctly avoids the sign-in screen during a recording, but never came back to it afterwards.
- **Fix:** after Stop it asks the owner to sign in and says that the recording is saved on the device.
  ([app.js](../frontend/app.js), `stopped` handler)

### R5. Tapping Record twice broke the start (Medium)

- **What happened:** the screen never reached "Recording".
- **Cause:** starting takes a moment, and a second tap in that time started a second recording over the first.
- **Fix:** a second start is ignored while one is in progress, and a failed start releases the microphone.
  ([recorder.js](../frontend/recorder.js), `start`)

### R6. One refused recording held up the others (Medium)

- **What happened:** if the server refused one recording, older ones waiting behind it never uploaded.
- **Cause:** the upload queue stopped at the first error of any kind.
- **Fix:** if the server answered with an error, go on to the next recording. Stop only when there is no
  connection. ([app.js](../frontend/app.js), `pumpOnce`)

### R7. A recording that reached 3 hours could be refused for good (High)

- **What happened:** the last moment of audio can run a fraction of a second past the limit. The server then
  refused the recording, and Retry sent the same length again. By calculation this happens with microphones at
  16, 24 and 44.1 kHz, but not at 32, 48 or 96 kHz.
- **Cause:** the app and the server enforced the same limit, with no allowance for rounding.
- **Fix:** the app never reports more than the limit. This also rescues recordings that were already refused.
  ([api.js](../frontend/api.js), `completeRecording`)

### Precautions added from reading, not reproduced by a test

- Requests that hang now time out, so they can't block uploads.
- A part that couldn't be put together is finished later from its saved pieces.
- The app warns if the microphone is muted or taken by another app, if you close it while it is still saving, and
  before you hide a recording that has no transcript yet.
- The app asks the browser not to clear its storage when space is short. The browser may refuse.
- The server saves the transcript before it prepares playback, so a playback problem can't cost the text.

## Problems found while building 005

| # | Problem | How it was found | Cause | Resolution |
|---|---|---|---|---|
| P1 | First request after a quiet spell took about 2.9 s | 30 days of server logs: 13 of 96 requests were slow starts | The AWS library loaded inside the first request, on a small server | Load it at startup and use a larger server: now 0.5–1.2 s. **Partly solved:** the goal is under 1 s |
| P2 | Sentence times could drift in long recordings | Measuring the stored parts | Recorded parts are 300.032 s long, not 300 | Use measured lengths |
| P3 | Renaming a folder could have started, and billed, a new transcription | Reading the upgrade design before running it | A file copy triggers the same event as a new recording | Skip recordings that already have a transcript. The 4 renames triggered no transcription |
| P4 | Text didn't follow the slider while playing; renewing the audio link could lose the position; search jumps could stay off screen | Re-reading the code before the first run | Separate update paths for playing and dragging; state changed too early | One update path; keep the position when renewing; scroll to the sentence |
| P5 | On a phone, the header covered part of the search box and the buttons wrapped | Screenshot at phone size; the tests had passed | "Sign out" wrapped and made the header taller | New phone layout, and a test for both |

## Problems in our own tests

These matter because a wrong test gives wrong confidence.

| # | Problem | Cause | Lesson |
|---|---|---|---|
| T1 | The offline test failed although the app was right | The fake API shared the website's address, unlike the real one, so the service worker answered for it | Make the test setup match the real one |
| T2 | A first check put only 77–78% of sentence times within a second | The speech detector used for checking missed quiet starts | Check the measuring tool before blaming the product. The corrected check gave 96% |
| T3 | Results of a paid test were not saved, so it was run and paid for twice | Output only printed | Save the results of anything slow or paid |
| T4 | The live playback check failed | Browsers block sound without a click, and the check didn't click | Reproduce what a user does, including the click |

## What went well

- Audio is deleted from the device only after the server has it. This limited the damage of every problem above.
- Transcripts were backed up before the upgrade and compared afterwards: all 8 were identical.
- The upgrade had a preview with its cost, and ran only after approval.

## What went wrong in the process

- **The most important path was tested least.** The release plan listed recording checks, but as steps for after
  the deploy. The report then offered a live recording test as something for the owner to try.
- **"All tests pass" said nothing about recording failures**, because no test covered them.

## Open items

| Item | Who | Tracked in |
|---|---|---|
| Test recording, lock screen and slider on a real iPhone. All browser tests used Chrome | Owner | T041 |
| Check the slow first request after a week of use | Next work session | [Research R8](../specs/005-audio-playback-sync/research.md) |

**Known limit:** iOS stops a web app's recording when the phone is locked, another app is opened or a call comes in.
What was recorded until then is kept, but the rest isn't recorded. For a conversation that can't be repeated, use a
second recorder as well.

## Run the checks again

```bash
node frontend/tests/run-browser-test.mjs      # includes all 13 recording tests; needs Google Chrome
python3 -m unittest discover -s backend/tests -t backend/tests
```

The lessons are kept as working rules in [self-improvement.md](self-improvement.md).
