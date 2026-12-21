#!/bin/sh
# measure.sh: R2's stand-in method (run.py), run again by R1 on 20 Dec 2026 on main 8554358a9 (bin/), its homes and runs on the mac's own disk.
# One warm-up run a harness in a kept home, then N timed runs a harness, the four harnesses in turn.
cd "$(dirname "$0")"
out=results.txt
{
  echo "date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "machine: $(sysctl -n hw.model), $(($(sysctl -n hw.memsize) / 1073741824)) GB, $(sysctl -n hw.ncpu) cores, macOS $(sw_vers -productVersion)"
  echo "load at start: $(sysctl -n vm.loadavg)"
  echo "ours: commit $(sed -n 1p bin/quicksilver.rev), sha256 $(sed -n 2p bin/quicksilver.rev)"
} > $out
for script in fix ten long hello; do
  for h in ours today opencode omp; do
    python3 run.py $h $script warm-$script-$h --home p1-$h > /dev/null 2>&1
  done
  n=5
  i=1
  while [ $i -le $n ]; do
    for h in ours today opencode omp; do
      line=$(python3 run.py $h $script $script-$h-$i --home p1-$h 2>&1 | head -1)
      echo "$script $i $line" >> $out
    done
    i=$((i + 1))
  done
done
echo "load at end: $(sysctl -n vm.loadavg)" >> $out
echo "done: $(date -u +%Y-%m-%dT%H:%M:%SZ)" >> $out
