# Conversation Transcriber

Record a conversation on your iPhone (installed to the home screen) or in a desktop browser, or upload an
existing audio file. Each recording
is transcribed through [OpenRouter](https://openrouter.ai) by a speech-to-text model you choose (default
**MAI-Transcribe 2**, `microsoft/mai-transcribe-2`). The model is helped by a custom vocabulary of your own
terms (and can optionally label who is speaking), and the transcript is saved to S3 as a text file in a folder per month:

```text
transcripts/2026-11/2026-11-11_14-30-05_3f2c9a1b.txt
```

Everything runs serverless on AWS and is deployed with Terraform. Each transcript gets an AI title and a short summary (Claude Haiku 5.5 via OpenRouter). Deleted
transcripts can be restored for 90 days.

Specs: [001 record & transcribe](specs/001-record-transcribe-pwa/spec.md),
[002 OpenRouter, model & vocabulary](specs/002-openrouter-transcription/spec.md),
[003 upload a file](specs/003-upload-audio-file/spec.md),
[004 delete/restore, AI titles](specs/004-transcript-delete-and-titles/spec.md),
[005 playback, search, fast opening](specs/005-audio-playback-sync/spec.md).

Reviews and ways of working: [recording safety review](docs/2026-12-15-recording-safety-review.md),
[working rules](docs/self-improvement.md), [improving the rules](docs/recursive-self-improvement.md).

## How it works

```text
 iPhone / desktop browser (one URL)
   │  microphone → AudioWorklet → 16 kHz mono WAV, saved to IndexedDB every 10 s
   │  every 5 min of audio → one WAV part (~9.6 MB), uploaded in the background while recording
   │
   ├─ sign in ───────────────────────────▶ Cognito (admin-created users only)
   ├─ POST /uploads (JWT) ───────────────▶ API Gateway ─▶ api Lambda ─▶ presigned POST (≤ 18 MB, audio/wav)
   ├─ POST part ─────────────────────────▶ S3  audio/<date>_<id>/part-000.wav, part-001.wav, …
   ├─ POST /recordings/{id}/complete ────▶ api Lambda ─▶ audio/<date>_<id>/manifest.json
   │                                               │ S3 event
   │                                               ▼
   │                       transcriber Lambda ── reads model  ◀─ SSM /<project>/transcription-model
   │                                          ── reads key    ◀─ SSM /<project>/openrouter-api-key (SecureString)
   │                                          ── reads terms  ◀─ S3  config/vocabulary.txt
   │                                          ── 4 parts at a time ─▶ OpenRouter /api/v1/audio/transcriptions
   │                                          ── title + summary ─▶ OpenRouter chat (anthropic/claude-haiku-5.5)
   │                                          ── writes transcripts/YYYY-MM/…txt + status/<id>.json
   │                                          ── writes timings/YYYY-MM/…json + recording.wav (all parts joined)
   ├─ GET status / months / transcripts ─▶ api Lambda (titles read from each transcript's header)
   ├─ GET /transcript/audio ─────────────▶ api Lambda ─▶ 1-hour link; the browser streams recording.wav from S3
   └─ delete / restore ──────────────────▶ api Lambda: transcripts/… ⇄ trash/transcripts/… (purged after 90 days)
 CloudFront (HTTPS, CSP) ─▶ private S3 bucket with the static PWA (no build step)
```

Why WAV and 5-minute parts? MAI-Transcribe 2 only accepts WAV, MP3 or FLAC, and browsers' built-in
recorders produce mp4/webm. OpenRouter takes audio as base64 JSON with a 25 MB per-request limit. A
5-minute 16 kHz WAV is 9.6 MB, or 12.8 MB once base64-encoded. Details:
[specs/002-openrouter-transcription/plan.md](specs/002-openrouter-transcription/plan.md).

## Repository layout

```text
backend/src/        core.py, timing.py, wav.py (pure logic) · openrouter_client.py · api.py · transcriber.py
backend/tests/      unittest suites with in-memory S3/SSM/HTTP fakes (offline, no AWS SDK needed)
config/             vocabulary.txt — the custom vocabulary (one term per line)
frontend/           static PWA: index.html, app.js, viewer.js, player.js, sync.js, library.js, recorder.js, importer.js, …
frontend/tests/     node suites (WAV/resampler, transcript sync) + headless-Chrome tests (import, saved transcripts, full app flow)
infra/              Terraform (S3, CloudFront, Cognito, API Gateway, Lambda, SSM)
scripts/            set-openrouter-key.sh · set-model.sh · push-vocabulary.sh · retitle.sh · upgrade-recordings.sh · create-user.sh · make_icons.py
specs/              Spec Kit specs, plans, tasks
docs/               reviews and working rules
```

## Prerequisites

- An AWS account and the AWS CLI v2, configured: `aws sts get-caller-identity` works. You need
  permissions to create S3, CloudFront, Cognito, API Gateway, Lambda, IAM, SSM and CloudWatch Logs
  resources.
- Terraform ≥ 1.6
- Python ≥ 3.11 (tests and helper scripts)
- Node.js ≥ 20 (only for the frontend unit tests)
- An OpenRouter account with credits and an API key (<https://openrouter.ai/keys>)

## 1. Run the tests

```bash
python3 -m unittest discover -s backend/tests -t backend/tests
node --test frontend/tests/wav.test.mjs frontend/tests/sync.test.mjs
node frontend/tests/run-browser-test.mjs      # headless Chrome: file upload, saved transcripts, playback, recording failures
terraform -chdir=infra fmt -check -recursive
terraform -chdir=infra init -backend=false && terraform -chdir=infra validate
```

## 2. Deploy

```bash
cp infra/terraform.tfvars.example infra/terraform.tfvars   # optional: region, project name, model, …
terraform -chdir=infra init
terraform -chdir=infra apply                              # ~5 min (CloudFront takes the longest)

./scripts/set-openrouter-key.sh                           # paste your sk-or-… key (stored as SSM SecureString)
./scripts/create-user.sh you@example.com                  # sets a permanent password (min 12 chars)

terraform -chdir=infra output app_url                     # open this URL on the phone and the computer
```

Terraform state is local (`infra/terraform.tfstate`, git-ignored). The OpenRouter key never enters
the state: Terraform creates a `REPLACE_ME` placeholder and ignores later changes to it.

### Install on iPhone

Open `app_url` in Safari, tap **Share → Add to Home Screen**, then launch it from the icon. Keep the app in
the foreground with the screen on while recording. iOS stops web-app recording in the background. The app
keeps the screen awake and saves what was captured if it is interrupted.

On a Mac or PC, use the same URL in Chrome, Edge or Safari. Chrome and Edge also offer **Install app**.

## 3. Upload an existing audio file

On the Record screen, tap **Upload an audio file** and pick an MP3, M4A (iPhone Voice Memos), WAV, FLAC,
or another format the browser can play; video files use their audio track. Check the title and the
**Recorded at** date. They default to the file name, and to the file's modified time minus its length,
and they decide the month folder and file name. Then tap **Transcribe**.

The browser converts the file to the same 5-minute 16 kHz WAV parts as a recording, so uploads, Retry,
limits (3 hours, 500 MB), and costs are identical. The transcript header shows `Source file: <name>`.
On iPhone, files up to about an hour work reliably. Use a computer for longer files, because decoding
happens in memory. Converted WAV is about 115 MB per hour to upload, often more than the original file.

## 4. Titles, summaries, delete and restore

- **Titles and summaries:** each new transcript gets an `AI title:` and a `Summary:` line at the top. They are
  written by Claude Haiku 5.5 (`anthropic/claude-haiku-5.5`) through OpenRouter and cost about US$0.001 per
  hour of audio. The Transcripts list shows the title, the date and time, and the summary. A title you
  type when recording takes precedence. If title generation fails, the transcript is still saved.
- **Older transcripts:** add titles with `./scripts/retitle.sh 2026-11` (one month per run; `--force`
  regenerates them).
- **Change or turn off the title model:** `./scripts/set-model.sh --summary <model>`, or `none` to turn it off.
- **Delete:** open a transcript and tap **Delete**. It moves to **Deleted** (the last chip in the
  Transcripts tab). That recording's raw audio is removed at the same time. Open it there and tap **Restore**
  to put it back in its month. Deleted transcripts are removed permanently 90 days after deletion.
- **Hide** in "On this device" only clears that device's local history. It never deletes a transcript.

### Listen and search

Open a transcript to play its recording. The sentence being spoken is highlighted, and the player shows it with the
one before and the one after, also while you drag the slider. Tap a sentence to hear it.

- **Search:** type a word or phrase, then use the arrows to step through the matches. The audio jumps to each one.
  The marks above the slider show where the matches are.
- **Keyboard:** Space or `k` plays and pauses, the arrow keys skip 10 seconds, and `/` opens the search.
- **Saved on the device:** transcripts you opened, plus the five newest of the month you are viewing, open at once and
  work offline. Audio is never saved and needs a connection. Signing out removes everything saved this way.
- **Older recordings** need one upgrade for dated folder names, playback and sentence times. Run it with no options to
  see what it would do and cost; transcripts are not changed.

  ```bash
  ./scripts/upgrade-recordings.sh             # preview
  ./scripts/upgrade-recordings.sh --rename    # dated folder names (free)
  ./scripts/upgrade-recordings.sh --timings   # playback and sentence times (about US$0.10 per hour of audio)
  ```

## 5. Change the transcription model

The model id is the SSM String parameter `/<project>/transcription-model`. A change applies to the **next
recording**, with no redeploy, and `terraform apply` will not overwrite it.

```bash
./scripts/set-model.sh                              # show the current model + OpenRouter STT models
./scripts/set-model.sh microsoft/mai-transcribe-2   # set it
```

Pick a model that accepts WAV audio (most speech-to-text models do). If a model rejects the request,
the recording shows Failed with the provider's message, and Retry works after you switch back. Each
transcript's header records the model that produced it.

## 6. Edit the custom vocabulary

`config/vocabulary.txt` holds one term per line. Blank lines and lines starting with `#` are ignored,
duplicates are removed, and terms longer than 100 characters are skipped. Up to 1000 terms are sent with
every request as OpenRouter `keyterms`. The terms are hints that bias spelling; the model is not forced to
use them.

```bash
$EDITOR config/vocabulary.txt
terraform -chdir=infra apply            # or, quicker: ./scripts/push-vocabulary.sh
```

If the provider rejects the vocabulary (e.g. too many terms for that model), the part is transcribed again
without it. The transcript header then says `Vocabulary: not applied (rejected by provider)`. Microsoft
recommends at most ~200 phrases for its phrase lists. If you see that message, shorten the list to your
most important terms.

## 7. Speaker labels

Off by default. To turn them on, set `speaker_labels = true` in `infra/terraform.tfvars` and run
`terraform -chdir=infra apply`. Transcripts then look like this:

```text
Speakers: labelled per 5-minute section; the same person can get a different number in another section

[00:00:02] Speaker 1: Shall we start with the deployment?

[00:00:06] Speaker 2: Yes, the Lambda cold start is the issue.
```

The model labels each 5-minute part on its own, so numbers can change between sections; the timestamps
keep the timeline continuous. If a model doesn't support speaker labels, the part is transcribed as plain
text.

## 8. Local frontend development

```bash
# 1. allow the local origin, then apply:   extra_allowed_origins = ["http://localhost:8000"]  in terraform.tfvars
# 2. create frontend/config.js from the outputs:
cp frontend/config.example.js frontend/config.js      # fill region, user_pool_client_id, api_url
python3 -m http.server -d frontend 8000              # open http://localhost:8000 (mic works on localhost)
```

`frontend/config.js` is git-ignored; Terraform generates the deployed one.

## Configuration reference

| Setting | Where | Default |
|---|---|---|
| Transcription model | SSM `/<project>/transcription-model` (`scripts/set-model.sh`) | `microsoft/mai-transcribe-2` |
| Title/summary model | SSM `/<project>/summary-model` (`scripts/set-model.sh --summary`) | `anthropic/claude-haiku-5.5` |
| OpenRouter API key | SSM SecureString `/<project>/openrouter-api-key` (`scripts/set-openrouter-key.sh`) | placeholder |
| Custom vocabulary | `config/vocabulary.txt` → `s3://<data-bucket>/config/vocabulary.txt` | 313 terms |
| Privacy routing | `openrouter_data_collection` (tfvars) | `deny` (only providers that don't store/train on audio) |
| Speaker labels | `speaker_labels` (tfvars) | `false` |
| Parallel requests | `transcribe_parallelism` | 4 |
| Raw audio retention | `audio_retention_days` | 365 days (transcripts are kept) |
| Region / name | `region`, `project` | `us-east-1`, `conversation-transcriber` |

## Costs (approximate, November 2026)

- **Idle:** under US$1/month. CloudFront, Lambda, API Gateway and Cognito stay within the free tiers at
  personal scale; S3 costs cents.
- **Transcription:** MAI-Transcribe 2 on OpenRouter costs about **US$0.10 per hour of audio**. The transcript
  header shows the cost reported by OpenRouter.
- **Titles and summaries:** Claude Haiku 5.5 costs about US$0.001 per hour of audio ($0.10/M input,
  $0.50/M output tokens).
- **Storage:** WAV is about 115 MB per hour and is stored twice: as parts, and joined for playback. Both are
  deleted after 1 year. At 1–2 GB of new audio a month, storage levels off at about 24–48 GB, roughly
  US$0.55–1.10 per month.
- **Playback:** about 115 MB of data per hour listened, within AWS's free transfer allowance at personal scale.
- **Mobile data:** about 115 MB per hour of recording. Uploads run in the background during recording.

## Limits

- Recording length: up to **3 hours**. You get a warning 5 minutes before, then it stops and is transcribed
  automatically. Recordings shorter than 1 second are discarded.
- Each part is 5 minutes and at most 18 MB. A recording has at most 36 parts.
- A crash or closed tab loses at most the last ~10 seconds. The rest is recovered and uploaded the next
  time the app opens.
- Speaker numbers are per 5-minute section, so the same person can be "Speaker 1" in one section and
  "Speaker 2" in the next. Timestamps run across the whole recording.
- Supported browsers: iPhone Safari on iOS 17+, plus current desktop Chrome, Edge and Safari 17+. Firefox
  is best-effort.

## Security

- Buckets are private, with TLS enforced and public access blocked. The site is only reachable through
  CloudFront, which sends a strict CSP and a `Permissions-Policy` that allows only the microphone.
- Every API route requires a Cognito JWT. Self sign-up is disabled, and users are created with
  `scripts/create-user.sh`.
- Audio plays through a link to that one file, which stops working after an hour. Transcripts saved in the browser
  can't be read by other websites (a browser extension with access to this site could), and are removed at sign-out.
- The OpenRouter key lives only in SSM SecureString. It is not in code, Terraform state or Lambda
  environment variables.
- Uploads are bounded: 18 MB per part, `audio/wav|mpeg|flac` only, 36 parts, 3 hours, and the API is
  throttled at 10 req/s. A leaked token therefore cannot run up unbounded cost.
- A failed transcription is never retried automatically by AWS (async retries = 0). Retry is your choice,
  and parts already transcribed are not billed again.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Failed: OpenRouter: API key rejected` | `./scripts/set-openrouter-key.sh`, then **Retry** in the app |
| `Failed: OpenRouter: insufficient credits` | Add credits at openrouter.ai, then **Retry** |
| `Failed: model '…' not found` | `./scripts/set-model.sh` to list valid models; set one; **Retry** |
| `Failed: OpenRouter: request rejected (404/400) … no endpoints` with privacy routing | Set `openrouter_data_collection = "allow"` and apply |
| Stays "Uploading" | Check connectivity. Uploads resume automatically when online or when the app is reopened |
| Microphone blocked | iPhone: Settings → Apps → Safari → Microphone. Mac: site settings in the address bar, plus System Settings → Privacy & Security → Microphone |

Logs:

```bash
aws logs tail /aws/lambda/conversation-transcriber-transcriber --follow
aws logs tail /aws/lambda/conversation-transcriber-api --follow
aws s3 ls s3://$(terraform -chdir=infra output -raw data_bucket)/transcripts/ --recursive
```

## Tear down

The data bucket holds your transcripts, and the user pool is deletion-protected. Both are deliberate.

```bash
B=$(terraform -chdir=infra output -raw data_bucket)
aws s3 cp s3://$B/transcripts ./transcripts-backup --recursive          # keep a copy
aws s3api delete-objects --bucket "$B" --delete "$(aws s3api list-object-versions --bucket "$B" \
  --query '{Objects: [Versions, DeleteMarkers][][].{Key: Key, VersionId: VersionId}}' --output json)"  # repeat while objects remain (≤1000 per call)
terraform -chdir=infra apply -var protect_user_pool=false        # lift Cognito deletion protection
terraform -chdir=infra destroy -var protect_user_pool=false
```
