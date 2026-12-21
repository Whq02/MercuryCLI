#!/bin/bash
# set.sh BIN TAG: the report's set on one binary, the mac's own disk for every home that is not the rig's; one heavy run at a time.
set -u
W=/Volumes/BIWIN/quicksilver-scratch
S=/private/tmp/mercury-501/-Users-user/27eef23b-a69c-47b1-897b-b3041e364c45/scratchpad/a0x3ilr3j
BIN=$1; TAG=$2; O=$S/numbers/$TAG; mkdir -p $O
cd /Users/user/Developer/quicksilver/.mercury/worktrees/agent-a0x3ilr3
echo "launch $(date -u +%H:%M:%S)" >> $O/progress
$W/drive/clock R1-$TAG-launch '~1' --runs 20 --env DRIVE_FIRST_EDIT=1 --face --serial --size 110x40 --bin $BIN > $O/launch.txt 2>&1
echo "keys $(date -u +%H:%M:%S)" >> $O/progress
K=$(python3 -c "print('|'.join('%tap 0.12 '+c for c in 'asdfghjklqwertyuiopz'))")
$W/drive/clock R1-$TAG-keys "$K|\x15|~0.5|hello|~0.5|\r|~3" --runs 4 --serial --size 110x40 --bin $BIN > $O/keys.txt 2>&1
python3 $S/numbers/keytimes.py R1-$TAG-keys-1 R1-$TAG-keys-2 R1-$TAG-keys-3 R1-$TAG-keys-4 > $O/keytimes.txt 2>&1
for r in 1 2; do
  N=R1-$TAG-mem-$r; rm -rf $W/drive/runs/$N
  echo "mem $r $(date -u +%H:%M:%S)" >> $O/progress
  python3 $S/numbers/sessionwatch.py $W/drive/runs/$N 75 0.3 $O/watch-$N.jsonl > /dev/null 2>&1 &
  timeout 200 $W/drive/drive $N '/context\r|~4|%mem start|?Type a prompt|~1|scalecrew 5 10 300\r|%at crew|%mem crew|~14|%mem settled' --size 110x40 --ceiling 120 --bin $BIN > $O/$N.txt 2>&1
  wait
  python3 $S/numbers/idlecalc.py $N $O/watch-$N.jsonl > $O/$N.calc 2>&1
done
echo "sets done $(date -u +%H:%M:%S)" >> $O/progress
