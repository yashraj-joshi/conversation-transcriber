# Conversation Transcriber

**Think out loud. Find it later.**

Talk for a minute or an hour. You get a written transcript with a title and a short summary, and every sentence
is linked to the moment you said it. Search for a word, tap it, and hear yourself say it.

It's a private web app for your phone and computer, running in your own AWS account.

![Dragging the slider shows the sentence at that moment, then a search for "garden" jumps between the places it was said](docs/images/demo.gif)

<sub>All notes in these pictures are invented.</sub>

**Jump to:** [What it's good for](#what-its-good-for) · [What it does](#what-it-does) ·
[Cost and privacy](#cost-and-privacy) · [Set it up on a Mac](#set-it-up-on-a-mac) ·
[Use it](#use-it) · [Make it yours](#make-it-yours) · [Problems?](#troubleshooting) ·
[For developers](#for-developers)

## What it's good for

Good ideas rarely arrive at a keyboard. They show up on a walk, while cooking, or just before you fall asleep.

| When you… | You end up with… |
|---|---|
| Talk through a problem on a walk | Your own reasoning in writing, and the exact moment it clicked |
| Keep a spoken journal | Entries sorted by month, each with a title and summary |
| Practice a talk, an interview or a language | What you really said, next to how it sounded |
| Plan a trip, a garden or a birthday out loud | A list you can search instead of a thought you lost |
| Catch an idea before it disappears | A note you can find by any word you remember |
| Save a family recipe or story, with their permission | The words, and the voice that said them |

### Please record responsibly

This is made for **your own voice and your own notes**. If anyone else can be heard, ask them first. In many places
the law requires everyone's permission, and workplaces, schools and clinics often have their own rules. Don't use it
to record people secretly.

## What it does

<table>
  <tr>
    <td width="33%"><img src="docs/images/phone-record.png" alt="Recording screen with a timer and Pause and Stop buttons"></td>
    <td width="33%"><img src="docs/images/phone-list.png" alt="List of notes for December, each with a title, date and summary"></td>
    <td width="33%"><img src="docs/images/phone-playback.png" alt="Transcript with the spoken sentence highlighted and the player below it"></td>
  </tr>
  <tr>
    <td><b>Talk.</b> Press Record, or upload an audio file you already have.</td>
    <td><b>Browse.</b> Notes are named, summarized and sorted by month.</td>
    <td><b>Listen and read together.</b> The current sentence is highlighted.</td>
  </tr>
</table>

- **A slider that shows words, not just minutes.** Finding one moment in a long recording usually means guessing.
  Here, as you drag, you see the sentence at that point, plus the one before and the one after. You can skim an hour
  by eye and let go where it matters.
- **Search that takes you to the sound.** Type a word and step through every place you said it. The audio jumps along,
  and small marks above the slider show where the matches are.
- **Tap any sentence to hear it.** Handy when the text looks odd and you want to know what you really said.
- **It learns your words.** Add names and terms that usually get misspelled, and the transcriber is told to expect them.
- **Built not to lose recordings.** Audio is saved on your device every 10 seconds while you talk, and stays there
  until the server has it. A lost connection costs you nothing, and a crash at most the last 10 seconds or so.
- **Quick to reopen.** Notes you've opened are kept on your device, so the text opens at once, even offline.

![Searching for "garden" on a computer: matches are highlighted in the text and marked on the slider](docs/images/desktop-search.png)

### Do you need this?

Maybe not. Phones already have good free recorders: if you only want a quick transcript, Voice Memos on an iPhone is
simpler and keeps recording while the phone is locked. This project is for you if you want summaries, search
that's linked to the audio, your own vocabulary, a choice of transcription model, or simply a system you own and can change.

## Cost and privacy

**Cost.** There is no subscription to this project. You pay the services it uses (prices from November 2026):

| | Roughly |
|---|---|
| Transcription, through OpenRouter | US$0.10 per hour of audio |
| Title and summary | US$0.001 per hour of audio |
| AWS, with light personal use | Under US$1 per month, growing to about US$1–2 as a year of audio builds up |

**Privacy.** Recordings and transcripts are stored in your own AWS account. Two things leave it:

- The **audio** and your **vocabulary list** go to [OpenRouter](https://openrouter.ai), which passes them to the
  company running the transcription model.
- The **transcript text** goes the same way to create the title and summary. You can [turn this off](#titles-summaries-and-deleting).

By default, requests are limited to providers that don't store your data or train on it. Still, don't say
passwords or card numbers out loud in a recording. More detail is under [Security](#security).

## Set it up on a Mac

You don't need to write any code. You'll copy commands into a terminal and wait for them to finish. These steps are
for macOS; the app itself then works in the browser on your phone and computer.

### Step 1: Create two accounts

1. **AWS**, which stores your recordings and runs the app: [create an account](https://aws.amazon.com/free/). It usually asks for a
   payment card. Then, in the AWS console:
   - Turn on two-step sign-in (MFA) for the account.
   - Create a user for yourself in **IAM** with console access and the `AdministratorAccess` policy, and use that user
     from now on instead of the main ("root") sign-in.
   - Create a small monthly alert under **Billing → Budgets**, for example US$5. It emails you; it doesn't stop spending.

   > New customers can get [credits](https://aws.amazon.com/free/). If you choose the **Free plan**, it closes after
   > 6 months or when the credits run out. Upgrade it before then to keep the app and your notes.

2. **OpenRouter**, which connects to the transcription models: [sign up](https://openrouter.ai), add a small amount of
   credit, and create a key at [openrouter.ai/keys](https://openrouter.ai/keys). US$5 covers roughly 45 hours of audio. Set a
   spending limit on the key if you like. Keep the key private, like a password.

### Step 2: Install the tools

Open the **Terminal** app and install [Homebrew](https://brew.sh), which installs everything else. When it finishes, it
prints a few "Next steps" commands; run those too.

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

Then:

```bash
brew install git python awscli
brew install hashicorp/tap/terraform
brew install --cask visual-studio-code
```

| Tool | What it's for |
|---|---|
| [VS Code](https://code.visualstudio.com) | Viewing and editing the files, with a terminal built in |
| Git | Downloading this project and its updates |
| [Terraform](https://developer.hashicorp.com/terraform) (1.6 or newer) | Creating everything in AWS for you |
| AWS CLI (2.32 or newer) | Signing in to AWS from your Mac |
| Python (3.11 or newer) | Used by the helper scripts |

### Step 3: Download the project

```bash
git clone https://github.com/yashraj-joshi/conversation-transcriber.git
cd conversation-transcriber
code .
```

The last line opens the folder in VS Code. Choose **Terminal → New Terminal** there, and run the remaining commands in it.

### Step 4: Sign in to AWS

```bash
aws login                       # opens your browser; if it asks for a region, us-east-1 is a good choice
aws sts get-caller-identity     # shows your account number if it worked
```

### Step 5: Choose your settings

```bash
cp infra/terraform.tfvars.example infra/terraform.tfvars
```

The defaults work. Two files are worth a look in VS Code:

- **`infra/terraform.tfvars`**: the AWS region, how long audio is kept (1 year), and speaker labels.
- **`config/vocabulary.txt`**: words the transcriber should expect. The list that comes with the project is an example, mostly
  software terms. Replace it with names, places and terms *you* use, one per line. The list is sent with every
  recording, so leave out anything secret.

### Step 6: Create the app in AWS

```bash
terraform -chdir=infra init
terraform -chdir=infra apply
```

Terraform lists what it will create (about 70 small items) and waits. Type `yes` to go ahead. It takes about 5 minutes and
ends with `Apply complete!`

> **Keep the file `infra/terraform.tfstate`.** It's Terraform's only record of what it created, and you need it to update
> or remove the app. Don't delete it or share it.

### Step 7: Add your key and create your login

```bash
./scripts/set-openrouter-key.sh               # paste your OpenRouter key; nothing shows as you paste
./scripts/create-user.sh you@example.com      # use your own email, then choose a password
```

The password needs at least 12 characters, with upper-case and lower-case letters and a number.

Nobody can sign up on their own. **Everyone you create a login for sees the same notes**, so only add people you would
share all of them with.

### Step 8: Open it and test it

```bash
terraform -chdir=infra output -raw app_url
```

Open that address on your computer, sign in, and record yourself for a minute. The transcript should appear under
**Transcripts** shortly after you press Stop.

**On your iPhone**, open the same address in Safari, tap **Share** (it may be behind the **•••** button), then **Add to Home
Screen**. Make a short test recording before you rely on it. On a computer, Chrome and Edge also offer **Install app**.

> **Keep the app open with the screen on while recording on a phone.** iOS stops web apps from recording when you lock the phone,
> switch apps or take a call. What you recorded up to then is kept.

### Updating later

```bash
git pull
aws login                       # if your sign-in has expired
terraform -chdir=infra init
terraform -chdir=infra apply
```

Read the list before typing `yes`. If you changed `config/vocabulary.txt`, Git may ask you to commit or stash it first.

## Use it

### Record

Press **Record**, talk, and press **Stop**. A recording can last up to 3 hours. The title is optional, because one is
written for you. On a computer, the Space bar starts and stops.

### Listen and search

Open a transcript to play its recording. The sentence being spoken is highlighted, and the player shows it with the
one before and the one after, also while you drag the slider. Tap a sentence to hear it.

- **Search:** type a word or phrase, then use the arrows to step through the matches.
- **Speed:** from 0.75x to 2x.
- **Keyboard:** Space or `k` plays and pauses, the arrow keys skip 10 seconds, and `/` opens the search.
- **Copy, Share or Download** the text with the buttons at the top.
- **Offline:** transcripts you opened, plus the five newest of the month you are viewing, are saved on the device. Audio is
  never saved and needs a connection. Signing out removes everything saved this way.

### Upload an existing audio file

On the Record screen, tap **Upload an audio file** and pick an MP3, M4A (iPhone Voice Memos), WAV, FLAC,
or another format the browser can play; video files use their audio track. Check the title and the
**Recorded at** date. They default to the file name, and to the file's modified time minus its length,
and they decide the month folder and file name. Then tap **Transcribe**.

The browser converts the file to the same 5-minute 16 kHz WAV parts as a recording, so uploads, Retry,
limits (3 hours, 500 MB), and costs are identical. The transcript header shows `Source file: <name>`.
On iPhone, files up to about an hour work reliably. Use a computer for longer files, because decoding
happens in memory. Converted WAV is about 115 MB per hour to upload, often more than the original file.

### Titles, summaries and deleting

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

## Make it yours

### Edit the custom vocabulary

`config/vocabulary.txt` holds one term per line. Blank lines and lines starting with `#` are ignored,
duplicates are removed, and terms longer than 100 characters are skipped. Up to 1000 terms are sent with
every request as OpenRouter `keyterms`. The terms are hints that bias spelling; the model is not forced to
use them.

```bash
code config/vocabulary.txt
terraform -chdir=infra apply            # or, quicker: ./scripts/push-vocabulary.sh
```

If the provider rejects the vocabulary (e.g. too many terms for that model), the part is transcribed again
without it. The transcript header then says `Vocabulary: not applied (rejected by provider)`. Microsoft
recommends at most ~200 phrases for its phrase lists. If you see that message, shorten the list to your
most important terms.

### Change the transcription model

The model id is the SSM String parameter `/<project>/transcription-model`. A change applies to the **next
recording**, with no redeploy, and `terraform apply` will not overwrite it.

```bash
./scripts/set-model.sh                              # show the current model + OpenRouter STT models
./scripts/set-model.sh microsoft/mai-transcribe-2   # set it
```

Pick a model that accepts WAV audio (most speech-to-text models do). If a model rejects the request,
the recording shows Failed with the provider's message, and Retry works after you switch back. Each
transcript's header records the model that produced it.

### Speaker labels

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

### All settings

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

## Limits

- **Recording length:** up to 3 hours. You get a warning 5 minutes before, then it stops and is transcribed
  automatically. Recordings shorter than 1 second are discarded.
- **Crashes:** a crash or closed tab loses at most the last ~10 seconds. The rest is recovered and uploaded the next
  time the app opens.
- **Browsers:** iPhone Safari on iOS 17+, plus current desktop Chrome, Edge and Safari 17+. Firefox is best-effort.
  Automated tests run in Chrome; playback and lock-screen controls still need a full check on a real iPhone.
- **Mobile data:** about 115 MB per hour, for recording and again for listening. Uploads run in the background while you record.
- **Storage:** audio is kept for 1 year, then deleted. Transcripts are kept until you delete them.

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
- Every login sees the same transcripts. There is no separation between users.

## Troubleshooting

| What you see | What to do |
|---|---|
| **During setup** | |
| `brew: command not found` | Run the "Next steps" commands Homebrew printed, then open a new terminal |
| AWS says `login` is an invalid choice | The AWS CLI is too old: `brew upgrade awscli` |
| Terraform: `No valid credential sources found`, or an expired token | Run `aws login` again. If it continues: `eval "$(aws configure export-credentials --format env)"`, then repeat the command |
| `Your account must be verified before you can add new CloudFront resources` | Some new AWS accounts see this. Open a case in the AWS Support Center under **Account and billing**, paste the full message, and run `apply` again once it's resolved |
| **In the app** | |
| `Failed: OpenRouter: API key rejected` | `./scripts/set-openrouter-key.sh`, then **Retry** in the app |
| `Failed: OpenRouter: insufficient credits` | Add credits at openrouter.ai, then **Retry** |
| `Failed: model '…' not found` | `./scripts/set-model.sh` to list valid models; set one; **Retry** |
| `Failed: OpenRouter: request rejected (404/400) … no endpoints` with privacy routing | No private provider is available for that model. Choose another model, or set `openrouter_data_collection = "allow"` (which permits providers that store data) and apply |
| Stays "Uploading" | Check connectivity. Uploads resume automatically when online or when the app is reopened |
| Microphone blocked | iPhone: Settings → Apps → Safari → Microphone. Mac: site settings in the address bar, plus System Settings → Privacy & Security → Microphone |

Logs:

```bash
aws logs tail /aws/lambda/conversation-transcriber-transcriber --follow
aws logs tail /aws/lambda/conversation-transcriber-api --follow
aws s3 ls s3://$(terraform -chdir=infra output -raw data_bucket)/transcripts/ --recursive
```

## Remove everything

The data bucket holds your transcripts, and the user pool is deletion-protected. Both are deliberate.

```bash
B=$(terraform -chdir=infra output -raw data_bucket)
aws s3 cp s3://$B/transcripts ./transcripts-backup --recursive          # keep a copy
aws s3api delete-objects --bucket "$B" --delete "$(aws s3api list-object-versions --bucket "$B" \
  --query '{Objects: [Versions, DeleteMarkers][][].{Key: Key, VersionId: VersionId}}' --output json)"  # repeat while objects remain (≤1000 per call)
terraform -chdir=infra apply -var protect_user_pool=false        # lift Cognito deletion protection
terraform -chdir=infra destroy -var protect_user_pool=false
```

## For developers

Python Lambdas and a plain JavaScript web app, with no frameworks, no build step and no packages to install. Everything is
deployed with Terraform.

### Architecture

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

### Repository layout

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

### Run the tests

The tests run offline and need no AWS account. They also need Node.js 20+ (`brew install node`) and Google Chrome.

```bash
python3 -m unittest discover -s backend/tests -t backend/tests
node --test frontend/tests/wav.test.mjs frontend/tests/sync.test.mjs
node frontend/tests/run-browser-test.mjs      # headless Chrome: file upload, saved transcripts, playback, recording failures
terraform -chdir=infra fmt -check -recursive
terraform -chdir=infra validate               # after terraform init
```

### Local frontend development

```bash
# 1. allow the local origin, then apply:   extra_allowed_origins = ["http://localhost:8000"]  in terraform.tfvars
# 2. create frontend/config.js from the outputs:
cp frontend/config.example.js frontend/config.js      # fill region, user_pool_client_id, api_url
python3 -m http.server -d frontend 8000              # open http://localhost:8000 (mic works on localhost)
```

`frontend/config.js` is git-ignored; Terraform generates the deployed one.

### Upgrade recordings made before playback existed

Only needed if you deployed a version from before December 2026.

- **Older recordings** need one upgrade for dated folder names, playback and sentence times. Run it with no options to
  see what it would do and cost; transcripts are not changed.

  ```bash
  ./scripts/upgrade-recordings.sh             # preview
  ./scripts/upgrade-recordings.sh --rename    # dated folder names (free)
  ./scripts/upgrade-recordings.sh --timings   # playback and sentence times (about US$0.10 per hour of audio)
  ```

### Storage costs in detail

WAV is about 115 MB per hour and is stored twice: as parts, and joined for playback. Both are deleted after 1 year. At 1–2 GB
of new audio a month, storage levels off at about 24–48 GB, roughly US$0.55–1.10 per month.

### Specs and reviews

The project is built spec first, with [Spec Kit](https://github.com/github/spec-kit):

- [001 record and transcribe](specs/001-record-transcribe-pwa/spec.md)
- [002 OpenRouter, model and vocabulary](specs/002-openrouter-transcription/spec.md)
- [003 upload a file](specs/003-upload-audio-file/spec.md)
- [004 delete, restore and AI titles](specs/004-transcript-delete-and-titles/spec.md)
- [005 playback, search and fast opening](specs/005-audio-playback-sync/spec.md)
- [Recording safety review](docs/2026-12-15-recording-safety-review.md): 13 ways a recording could fail, and what was fixed
- [Working rules](docs/self-improvement.md) and [how they improve](docs/recursive-self-improvement.md)

## License

[MIT](LICENSE). You can use, change and share this project, as long as you keep the license notice. It comes with no warranty.
