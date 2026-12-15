# Data Model: Audio Playback with Synced Transcript

Server data is S3 objects (layout: [contracts/storage-layout.md](./contracts/storage-layout.md)). Device data is
IndexedDB. No database is added.

## Recording folder

`<folder>` = `YYYY-MM-DD_HH-MM-SS_<recordingId>`, from the local start time (`startedAt` + `tzOffsetMinutes`,
whole seconds). Older recordings use `<recordingId>` alone until renamed.

| Object | Change |
|---|---|
| `part-NNN.wav` | None |
| `manifest.json` | `parts[].key` uses the folder it is in |
| `recording.wav` | **New.** All pieces as one 16 kHz mono WAV. Missing pieces are silence |

**Rules**: the folder name is always built by the server from validated fields. A recording's objects are all in
one folder. `recording.wav` is written only when every byte is accounted for (44 + sum of the piece data).

## Timing: `timings/YYYY-MM/<transcript name>.json`

| Field | Type | Notes |
|---|---|---|
| `v` | int | `1` |
| `recordingId` | UUID | Matches the transcript's metadata |
| `durationSeconds` | number | Sum of the measured piece lengths |
| `bodyLength` | int | UTF-16 length of the transcript body (the text after the first blank line) |
| `audioStoredAt` | ISO time | When `recording.wav` was written; used for "removed on" |
| `gaps` | `[[start, end]]` | Seconds with no audio, usually empty |
| `sentences` | `[[c0, c1, t0, t1, flags]]` | Offsets into the body, then seconds. `flags` bit 0 = approximate |

**Rules**
- Sentences are in order and don't overlap: `c0 < c1 ≤ next c0`, `t0 ≤ t1`, and `t0` never decreases.
- If `bodyLength` doesn't match the body, the client ignores the timings and shows plain text.
- Title and summary changes alter only the header, so timings stay valid.
- Kept as long as the transcript. Moves to `trash/timings/…` on delete and back on restore.
- Size: about 100 KB for 3 hours.

## Per-piece result: `work/<folder>/part-NNN.json`

Adds `words` (`[[text, start, end, speaker?]]`, seconds from the start of the piece), `audioSeconds` (measured)
and `timed` (word times were requested). A cached result with no `timed` flag is used for text but not for times.

## Transcript audio state (computed, not stored)

| State | When | Player shows |
|---|---|---|
| `available` | `recording.wav` exists | Player, and "Audio kept until <date>" |
| `expired` | File gone, `audioStoredAt` + retention has passed | "Audio was removed on <date>" |
| `none` | Anything else, including deleted and restored transcripts | "Audio is not available" |

`removesAt` is the file's last-modified time plus the retention setting, rounded up to midnight UTC as S3 does.

## On the device

Database `ct-library` (new). The existing `conversation-transcriber` database is unchanged, except that new
recordings carry `layout: 2`.

| Store | Key | Value |
|---|---|---|
| `transcripts` | transcript key | `text`, `timing`, `audio`, `version`, `savedAt` |
| `lists` | `months`, `deleted` or `YYYY-MM` | items, `savedAt` |
| `positions` | transcript key | `seconds`, `rate`, `updatedAt` |

**Saved transcript lifecycle**

```text
not saved ──open / prefetch──▶ saved ──open──▶ shown, checking
                                 ▲                  ├─ not modified ──▶ saved
                                 │                  ├─ changed ───────▶ replaced, reading position kept
                                 └──────────────────┤
                                                    ├─ offline ───────▶ saved (stays readable)
                                                    └─ 404 ───────────▶ removed, owner told
sign-out or session expiry, from any state ──▶ whole database cleared
```
