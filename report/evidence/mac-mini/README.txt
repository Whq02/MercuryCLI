The Mac mini measurements of section 3.1, Mercury 2.0 at main 27109f7d1, from R1 (board seq 4917), 2026-12-20 21:56 to 22:08 UTC.
set.sh runs the starts (launch.txt), the keys (keys.txt, keytimes.txt from keytimes.py) and the two memory pairs (R1-m27109f7d1-mem-1.calc and -2.calc from sessionwatch.py and idlecalc.py).
rest-R1-hour.calc: idlecalc.py on the run R1-hour (started 21:56:22): the processor seconds of each process in the ten idle minutes after the five-crewmate turn (the row 'cpu settled->idle10').
cold-27109f7d1.json: coldbuild.py, a local clone built with ./build from the seed.
The run folders are under /Volumes/BIWIN/quicksilver-scratch/drive/runs/ (R1-m27109f7d1-launch-1 to -20, R1-m27109f7d1-keys-1 to -4, R1-m27109f7d1-mem-1 and -2, R1-hour).
old-3c724df0f/ holds the earlier starts and keys on main 3c724df0f, which this set replaced in the report.
cold-e6fb054fb.json: the same cold build read again on main e6fb054fb (it holds the heap mend ee31482d9), 2026-12-20 22:13 UTC. Section 2.2 uses it.
R1-me6fb054fb-mem-1.calc and -2.calc: the two memory pairs read again on e6fb054fb; they match the 27109f7d1 pairs within 2 MB for Mercury 2.0, so the table keeps the 27109f7d1 set.
coldpeak.txt: R2's reading of where the build's peak is (2026-12-20 22:21 UTC, main 2c9c037ea): the last step of seed/build, on the seed's runtime, which never frees.
hour-R1-hour.calc: idlecalc.py over the whole hour of the run R1-hour (21:56 to 22:57 UTC): the rows 'idle60' (memory after the hour) and 'cpu settled->idle60' (the processor over the hour).
cold-22b6ca832.json: the cold build on the preview commit 22b6ca832 (it holds the two-step seed), 2026-12-20 23:04 UTC. Section 2.2 uses it.
rest-preview-22b6ca832.calc: idlecalc.py over the run R1-rest-preview on the preview commit 22b6ca832 (23:05 to 23:15 UTC): the ten idle minutes after a five-crewmate turn (row 'cpu settled->idle10'). Section 3.1 uses it for the ten-minute row.
