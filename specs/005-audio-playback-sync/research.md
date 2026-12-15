# Research: Audio Playback with Synced Transcript, Search, and Instant Opening

**Date**: 2026-12-15 | **Plan**: [plan.md](./plan.md) | **Spec**: [spec.md](./spec.md)

"Measured" means checked on 2026-12-15 against the deployed system or the live OpenRouter API. Model tests
used computer-generated speech, never the owner's recordings.

## R1. Getting sentence times from the current model

- **Decision**: Always request `response_format: "verbose_json"` with `timestamp_granularities: ["segment",
  "word"]`, and build sentences from the words. Keep `microsoft/mai-transcribe-2`.
- **Measured** on a 292 s clip with 69 sentences at known times:
  - 606 words returned, each with `word`, `start`, `end` (plus `speaker` with speaker labels on). Words keep
    their punctuation, and splitting `text` on whitespace gives exactly the same list as `words`.
  - Sentence start error: median 0.12 s, maximum 0.23 s, over the 66 sentences the check could match.
  - `segments` holds **one** segment for the whole piece, so it is useless for syncing.
  - The full 313-term vocabulary gave identical text and times, sent as `keyterms` or as `phraseList`.
    Speaker labels gave identical text and times too.
  - Cost US$0.00814 for 293 s, the normal US$0.10 per hour.
- **Real recording** (gate T026, a 23-minute conversation, 390 sentences, US$0.04 per run): of the 75 sentences
  that follow a pause, 72 (96%) start where the audio itself shows speech starting. For 58 of them an automatic
  speech detector agrees within 1 s (median difference 0.05 s); for 14 more it found nothing, but the sound level
  rises by at least 6 dB at the claimed start (19% of random points do). The other 3 start too quietly to tell.
  Sentences that follow on without a pause can't be checked this way, so quickstart scenario 1 remains the final
  check, by ear.
- **Alternatives**: `mai-transcribe-2.5`, `cohere/transcribe-2` and `grok-stt-2.0` are equally usable (table in
  the spec), but switching gains nothing noticeable. Forced alignment in Lambda needs a large ML dependency.

## R2. Words → sentences

- **Decision**: A pure function splits the words at sentence punctuation, at pauses of 2 s or more, and at a
  change of speaker. Common abbreviations ("Dr.", "e.g.") don't end a sentence. A sentence over 30 words is
  split at its last comma, or at 40 words if it has none.
- Each sentence is stored as **character offsets into the transcript body** plus start and end times. The text is
  not duplicated, so it cannot drift from the transcript. Offsets count UTF-16 units, because that is how
  JavaScript indexes strings; Python must convert (an emoji is 1 in Python and 2 in JavaScript).
- **Matching words to text**: compare token by token. If the lists differ (speaker prefixes, or existing
  transcripts transcribed again), use `difflib.SequenceMatcher` and interpolate the unmatched words. A sentence
  with fewer than half its words matched is marked approximate.
- **No word times returned**: spread the sentences over the piece in proportion to their length, marked
  approximate.

## R3. Piece offsets must use real lengths

- **Decision**: A piece starts at the sum of the **measured** lengths of the pieces before it,
  `(bytes − 44) / 32000`, not at `index × 300`.
- **Measured**: recorded pieces are 300.032 s long, because the recorder closes a piece on the first audio
  block past 300 s. Imported pieces are exactly 300.000 s. Over 36 pieces the error would reach 1.1 s, which
  breaks SC-003. Today's speaker-label timestamps have this error as well and are fixed by the same change.

## R4. One continuous, seekable track

- **Decision**: After transcription, the transcriber joins the pieces into one `recording.wav` in the same
  folder. The player is a single `<audio>` element pointing at it.
- **How**: an S3 multipart upload. Part 1 is uploaded from memory: a new 44-byte header for the full length
  plus the first piece's samples. Each later piece is added with `UploadPartCopy` and `bytes=44-`, so its data
  never passes through Lambda. S3 requires at least 5 MB for every part except the last; full pieces are
  9.6 MB. Any shorter middle piece is merged in memory with the next one. One-piece recordings are copied.
- **Why**: it gives gapless playback, exact seeking by byte range, lock-screen support and speed control from
  the browser itself, with almost no player code. It also gives the owner one file to download per recording.
- **Cost**: audio storage doubles, to about US$0.06 per hour of audio for the year. The pieces are kept so that
  Retry and later re-transcription work unchanged.
- **Missing piece** (only possible for old or damaged recordings): silence of the same length is inserted and
  the range is recorded, so the timeline stays right and the player can name the gap.
- **Alternatives**:
  - *Switch files every 5 minutes, or alternate two `<audio>` elements*: audible gaps, and starting a second
    element while the iPhone is locked is unreliable.
  - *Web Audio API*: gapless, but decodes about 58 MB per piece, changes pitch with speed, and is suspended
    when the phone locks.
  - *Service worker stitching the pieces into a virtual file*: iOS can stop the worker in the background.
  - *Compressed audio (AAC/MP3)*: about 4–8 times smaller, but needs ffmpeg as a Lambda layer (Constitution V).
    Worth revisiting if mobile data becomes a concern: playback uses about 115 MB per hour.

## R5. Giving the browser access to audio

- **Decision**: `GET /transcript/audio?key=…` (signed-in users only) returns a presigned S3 GET URL for that
  one file, valid for 1 hour. The player requests it when a transcript opens, so that Play responds at once and
  inside the tap, as iOS requires.
- **Renewal**: at 50 minutes, or on a media error, the player gets a new URL, restores the position and
  continues. It waits for a pause between sentences if one comes within 5 minutes. A URL can also die early when
  the Lambda role's own credentials expire; the error path covers that.
- The URL is signed with `Cache-Control: no-store`, so that audio isn't left in the browser's disk cache.
- The content security policy needs the data bucket's host in `media-src`. No S3 CORS change is needed for a
  plain `<audio>` element.
- **Alternatives**: CloudFront signed cookies need a key pair and a second distribution behavior. Streaming
  through Lambda hits the 6 MB response limit.

## R6. Audio is not saved on the device

- **Decision**: Save transcripts, timings and lists on the device, but not audio. This amends FR-022.
- **Why**: audio is the most sensitive and by far the largest content (a 3-hour recording is 345 MB). Saving
  it would compete with recordings waiting to upload and need range handling in the service worker. The request
  was about transcripts reloading, and audio already starts within about a second from S3.

## R7. Transcripts on the device

- **Decision**: A new IndexedDB database, `ct-library`, separate from the recording queue, with stores for
  transcripts, lists and playback positions. Show the saved copy first, then check the server with the saved
  `version`; the server answers "not modified" or sends the new content.
- **Why a separate database**: sign-out can clear all of it with no chance of touching recordings that haven't
  uploaded (SC-009), and the existing database needs no migration.
- **Sign-out**: `auth.signOut()` also runs when a session expires, so it emits an event that clears the library,
  the screen and the player. Requests still in flight are dropped, so nothing is written back afterwards. The
  app also clears the library at startup if nobody is signed in.
- **Prefetch**: after a list loads, the five newest transcripts not yet saved are fetched one at a time.
- **Encryption**: not added. The key would have to sit next to the data, so it would not protect anything beyond
  the device's own encryption and the browser's per-site isolation.
- **Alternatives**: caching API responses in the service worker is harder to clear reliably and doesn't
  understand versions, deletes or sign-out.

## R8. The 3-second first request

- **Measured** over 30 days: 13 of 96 API requests were cold, median 2,882 ms. The other 83 had a median of
  66 ms. Lambda's own initialization is only about 115 ms, so the rest is spent inside the request.
- **Cause**: `api.py` imports boto3 and creates the S3 client inside the first request, on a 256 MB function,
  which gets a small share of a CPU.
- **Decision**: do that work while the module loads (tests still inject fakes), and raise the API function to
  1024 MB, since Lambda allots CPU in proportion to memory. Also send one lightweight request when the app
  opens, so the server is usually awake before a transcript is tapped.
- **Expected**: under 1 s cold. This is an estimate, to be measured after deploy. At this volume the cost stays
  within the free tier.
- **Result** (2026-12-15, after deploy): six cold requests took 0.51, 0.65, 0.68, 1.01, 1.17 and 1.23 s (init plus
  duration, without network time), against a 2.9 s median before. Better, but not always under 1 s. The wake-up
  request and the saved transcripts hide most of it. Check again after a week of normal use.
- **Fallback** if it is still over 1 s: Lambda SnapStart, which supports Python. Check its price first.
- **Rejected**: provisioned concurrency. It bills around the clock and goes against Constitution II.

## R9. Folder names without an index

- **Decision**: `audio/YYYY-MM-DD_HH-MM-SS_<recordingId>/`, and the same under `work/`.
- **Finding the folder**: a transcript's file name already contains the same date and time, and its metadata has
  the full recording ID. Together they give the folder name exactly, with no listing or index. The old name,
  `audio/<recordingId>/`, is tried second.
- **Uploads**: the app sends the start time and time zone with each upload request, and the server builds the
  name. Recordings created by the old app version have no `layout: 2` mark and keep the old folder, so one
  recording is never split across two folders.
- **Alternative**: having the app send the folder name. Rejected, because the server must never accept a storage
  path from a client.

## R10. Upgrading existing recordings

- **Decision**: one script, `scripts/upgrade-recordings.sh`, in two steps:
  1. **Rename**, run with the owner's own AWS credentials. Copy, compare sizes and checksums, then delete.
     Lambda therefore needs no permanent permission to delete audio.
  2. **Join and add times**, run by the transcriber, one recording per call. The script prints the cost, based
     on each recording's own past cost, and asks before starting.
- **Risk found**: copying `manifest.json` to a new folder fires the event that starts a transcription. Today it
  is skipped because the status says "done", but status files expire after 90 days and audio now lasts a year, so
  an older recording would be transcribed and billed again. The transcriber must also skip any recording with
  no status whose transcript already exists.
- The saved transcript is never rewritten. New word times are matched to its existing text (R2).

## R11. Smooth slider and highlighting

- **Decision**: a native range input. While dragging, only the clock and the three-sentence preview update,
  once per frame, using a binary search over times already in memory. The audio position changes on release.
- A 3-hour transcript is about 2,500 sentences. Each is one element, and `content-visibility: auto` skips
  off-screen paragraphs.
- **Search**: a case-insensitive pattern over the body text, so phrases can cross sentences. Matches are drawn
  with the CSS Custom Highlight API, falling back to highlighting the whole sentence. Slider marks are drawn on
  one canvas, so hundreds of matches stay cheap.

## R12. iPhone behavior

- **Decision**: one `<audio>` element plus the Media Session API for lock-screen play, pause and 10-second skips.
- **Known risk**: there are public reports of home-screen web apps losing lock-screen control after being paused
  for a while (about 30 s in one). Reopening the app recovers it. This needs testing on the owner's iPhone; the
  position is saved often, so nothing is lost.
- Starting a recording stops playback, and Play is disabled while recording.

## Sources

[OpenRouter speech-to-text](https://openrouter.ai/docs/guides/overview/multimodal/stt) ·
[S3 UploadPartCopy](https://docs.aws.amazon.com/AmazonS3/latest/API/API_UploadPartCopy.html) ·
[Lambda cold starts](https://aws.amazon.com/blogs/compute/understanding-and-remediating-cold-starts-an-aws-lambda-perspective/) ·
[Media Session guide](https://web.dev/articles/media-session) ·
[lock-screen report, Apple forums](https://developer.apple.com/forums/thread/762582) ·
[WebKit bug 243258](https://bugs.webkit.org/show_bug.cgi?id=243258)
