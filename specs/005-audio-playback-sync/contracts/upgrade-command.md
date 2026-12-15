# Command Contract: `scripts/upgrade-recordings.sh`

Upgrades recordings made before 005 (FR-014, FR-026). Uses the owner's AWS credentials.

| Call | Effect |
|---|---|
| `./scripts/upgrade-recordings.sh` | Shows what would change and the cost. Changes nothing |
| `./scripts/upgrade-recordings.sh --rename` | Renames old folders. Free |
| `./scripts/upgrade-recordings.sh --timings` | Creates `recording.wav` (free) and adds sentence times (paid). Shows the cost and asks first; `--yes` skips the question |

**Guarantees**

- Safe to run again: finished recordings are skipped, and paid results are cached per piece.
- An old folder is deleted only after every copy matches in size and checksum.
- Transcript text, title and summary are never changed.
- Recordings that aren't finished, or that have no manifest, are listed and left alone.
- One line per recording, then totals. Exit code 0 if nothing failed, otherwise 1.

**Lambda event used by `--timings`**, one recording per call:
`{"action": "add-timings", "key": "transcripts/YYYY-MM/<name>.txt"}` →
`{"state": "done" | "skipped" | "failed", "sentences": 0, "approximate": 0, "cost": 0.0, "error": null}`
