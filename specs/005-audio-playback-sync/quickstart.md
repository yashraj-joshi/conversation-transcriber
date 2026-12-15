# Quickstart: Validating 005

Contracts: [API](./contracts/api.yaml), [storage](./contracts/storage-layout.md),
[upgrade command](./contracts/upgrade-command.md). Data: [data-model.md](./data-model.md).

## 1. Offline checks

```bash
python3 -m unittest discover -s backend/tests
for t in frontend/tests/*.test.mjs; do node "$t"; done
node frontend/tests/run-browser-test.mjs            # needs Google Chrome
terraform -chdir=infra fmt -check && terraform -chdir=infra validate
```

All pass, with no AWS or network access.

## 2. Deploy and upgrade

```bash
terraform -chdir=infra plan      # expect no destroys and no change to the user pool or data bucket
terraform -chdir=infra apply
./scripts/upgrade-recordings.sh             # preview: 4 recordings, about US$0.06
./scripts/upgrade-recordings.sh --rename
./scripts/upgrade-recordings.sh --timings
```

Then run the first command again: nothing is left to do. Check that every transcript is byte-identical to a copy
taken beforehand, and that no new transcription was billed by `--rename`.

## 3. Scenarios

| # | Do this | Expect | Covers |
|---|---|---|---|
| 1 | Pick 20 sentences across the 23-minute recording, tap each | Each is heard within 1 s of its first word in at least 19 cases. **Do this before building more UI** | SC-003 |
| 2 | Record 12 minutes, saying a known phrase near 5:00 and 10:00. Play across both | No gap, highlight stays in step | US1, FR-002 |
| 3 | Drag the slider end to end on the phone | Time and three sentences follow the finger; audio moves on release | SC-001, SC-002 |
| 4 | Search for a word said three times, step through | Count, slider marks, and audio at each match | US2 |
| 5 | Open five transcripts, go back to each, then repeat in airplane mode | Immediate every time | US3, SC-004 |
| 6 | Leave the app idle for an hour, open an unsaved transcript | Under 1 s | SC-005 |
| 7 | Start a recording offline, sign out, inspect site storage, sign in, reconnect | `ct-library` is empty after sign-out; the recording still uploads | SC-009 |
| 8 | Delete a transcript on the phone while it is saved on the computer | The computer removes it at its next check and says so | FR-023 |
| 9 | Play on the iPhone home-screen app, lock, skip, pause 1 minute, resume | Skips work. Note whether resume works after the pause (R12) | US5 |
| 10 | Play a recording, then tap Record | Playback stops first | Edge case |
| 11 | Play for over 1 hour | Continues through the link renewal | FR-009 |
| 12 | Open `/transcript/audio` without a token; try a link after 1 hour | 401; 403 | FR-009 |
| 13 | Make a new recording, look in S3 | Folder starts with the same date and time as its transcript | US4 |

## 4. Cold-start check

After an idle hour, open the app, then compare cold requests (those with `Init Duration`) with the 2.9 s baseline:

```bash
aws logs filter-log-events --log-group-name /aws/lambda/conversation-transcriber-api \
  --filter-pattern '"Init Duration"' --query 'events[-5:].message' --output text
```

`Duration` + `Init Duration` should be under 1 s. If not, see the fallback in [research R8](./research.md).
