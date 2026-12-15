#!/usr/bin/env bash
# Upgrade recordings made before spec 005: dated folder names, one joined audio file, and sentence times.
# Usage: ./scripts/upgrade-recordings.sh                     show what would change and the cost
#        ./scripts/upgrade-recordings.sh --rename            rename old folders (free)
#        ./scripts/upgrade-recordings.sh --timings [--yes]   join audio and add sentence times (asks before paying)
source "$(dirname "$0")/_common.sh"
exec python3 "$ROOT/scripts/upgrade_recordings.py" \
  --bucket "$(tf_out data_bucket)" --function "$(tf_out project_name)-transcriber" "$@"
