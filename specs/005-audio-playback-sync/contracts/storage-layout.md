# Storage Layout Contract: changes for 005

Extends the [001 layout](../../001-record-transcribe-pwa/contracts/storage-layout.md), which is updated when this
ships. Only changes are shown.

```text
s3://<project>-data-<account-id>/
├── audio/                                                    # expires after 365 days
│   ├── 2026-11-11_14-30-05_3f2c9a1b-1234-4abc-8def-0123456789ab/   # was: 3f2c9a1b-…/
│   │   ├── part-000.wav
│   │   ├── part-001.wav
│   │   ├── manifest.json
│   │   └── recording.wav                                     # new: the whole recording in one file
│   └── <recordingId>/                                        # old name; still readable
├── work/<same folder name>/part-NNN.json                     # expires after 365 days
├── timings/2026-11/2026-11-11_14-30-05_3f2c9a1b.json         # new: kept with the transcript
└── trash/timings/2026-12/<name>.json                         # new: removed 90 days after deletion
```

1. The folder's date and time equal those at the start of the transcript's file name.
2. Reads try the dated folder first, then `<recordingId>/`. Deletes clear both, under `audio/` and `work/`.
3. Writers: the transcriber writes `timings/` and `recording.wav`. The API moves `timings/` to and from `trash/`.
   The owner's script renames folders.
4. Only an object ending in `manifest.json` starts a transcription. A recording that has no status but already
   has a transcript is never transcribed again.
5. Old versions of `timings/` objects expire after 90 days, as for `transcripts/`.
