# Storage Layout Contract (S3 data bucket)

```text
s3://<project>-data-<account-id>/
├── audio/                                   # transient, expires after audio_retention_days (default 365)
│   ├── YYYY-MM-DD_HH-MM-SS_<recordingId>/   # same date and time as the transcript's file name (005)
│   │   ├── part-000.wav
│   │   ├── part-001.wav
│   │   ├── manifest.json                    # written last; its creation triggers transcription
│   │   └── recording.wav                    # the parts joined into one file, for playback (005)
│   └── <recordingId>/                       # name used before 005; still read
├── status/                                  # transient, expires after 90 days
│   └── <recordingId>.json
├── work/                                    # per-part results (002); expires with audio/
│   └── <same folder name as audio/>/part-NNN.json
├── timings/YYYY-MM/<name>.json              # when each sentence is spoken (005); kept with its transcript
├── trash/transcripts/YYYY-MM/<name>.txt     # deleted transcripts (spec 004); purged 90 days after deletion
├── trash/timings/YYYY-MM/<name>.json        # their timings (005); purged with them
├── config/
│   └── vocabulary.txt                       # custom vocabulary (002), uploaded by Terraform
└── transcripts/                             # retained (bucket versioning on)
    ├── 2026-10/
    │   ├── 2026-10-02_09-15-00_a1b2c3d4.txt
    │   └── 2026-10-28_18-03-44_e5f6a7b8.txt
    └── 2026-11/                             # one folder per month (recording start, local time)
        ├── 2026-11-03_08-00-12_0c1d2e3f.txt
        └── 2026-11-11_14-30-05_3f2c9a1b.txt # name starts with date-time → lexical order = chronological order
```

Rules:

1. Folder: `transcripts/YYYY-MM/`, using the recording **start** time in the recording device's local time zone
   (phone or computer; the layout is the same for every device).
2. File: `YYYY-MM-DD_HH-MM-SS_<first 8 hex chars of recordingId>.txt`.
3. S3 lists keys in UTF-8 binary order, so the S3 console and `aws s3 ls` show files oldest → newest.
   The API returns them newest first.
4. The transcriber Lambda writes `transcripts/`, `timings/`, `status/`, `work/` and `audio/…/recording.wav`.
   Presigned POSTs (from the API) write the parts, and the API writes the manifest. The API moves transcripts and
   timings to and from `trash/`. Only Terraform (or `scripts/push-vocabulary.sh`) writes `config/`.
   `scripts/upgrade-recordings.sh`, run by the owner, renames old folders.
5. Reads try the dated folder first, then `<recordingId>/`. Deletes clear both, under `audio/` and `work/` (005).
6. Only an object ending in `manifest.json` starts a transcription. A recording that has no status but already has
   a transcript is never transcribed again (005).
