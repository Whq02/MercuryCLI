#!/bin/sh
# final.sh: OMP's head warmed by one hello, then three passes of ours (z) and OMP side by side on all twelve tasks, back to back.
R=/Volumes/BIWIN/quicksilver-scratch/tmp/R2/real
cd "$R" || exit 1
python3 real.py A none warm-A-fin --slot 0 | tail -1
for i in 1 2 3; do
  echo "pass fin$i at $(date +%H:%M:%S), spent $(cat "$RELAY_LEDGER")"
  python3 stage.py "fin$i" zA all --slots 3
done
echo "done at $(date +%H:%M:%S), spent $(cat "$RELAY_LEDGER")"
