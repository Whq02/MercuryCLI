# Cost on the real wire, 20 December 2026 (evening)

Model: Opus 5.5 at effort high on every harness (each request asks max_tokens 128000, effort high, adaptive thinking, summarized display). Twelve fixed tasks: real Python libraries with failing tests (method/make_tasks.py). A run is one task in a fresh session. Cost is the provider's own usage on each answer, priced at Opus 5.5's list prices (method/relay.py). Every run counts, failed or not. Passes run side by side in the same minutes; each harness's cached prompt start is warmed by one short request first.

## The three-harness table (21:56 to 22:00; file runs-three.tsv)
| arm | runs | solved | dollars a run | requests | plain input | written | read | output | wall s (median) | memory MiB (median) |
|---|---|---|---|---|---|---|---|---|---|---|
| ours, main 27109f7d1 | 36 | 36 | 0.0527 | 4.42 | 11 | 4,431 | 41,361 | 1,111 | 13 | 37 |
| OMP 19.8.6 | 36 | 36 | 0.0588 | 4.94 | 12 | 4,121 | 76,244 | 1,145 | 16 | 358 |
| opencode 2.6.6 | 36 | 36 | 0.0750 | 6.08 | 16 | 8,100 | 52,234 | 1,231 | 15 | 96 |

Dollars a run by pass: ours 0.0535, 0.0499, 0.0546; OMP 0.0584, 0.0589, 0.0591; opencode 0.0760, 0.0773, 0.0718.

## The two changes priced before it
ChangeSet behind ToolSearch (21:36 to 21:40; runs-deferral.tsv):
| arm | runs | solved | dollars a run | requests | plain input | written | read | output | wall s (median) | memory MiB (median) |
|---|---|---|---|---|---|---|---|---|---|---|
| ours, main 476d7946b (his two sentences in) | 36 | 36 | 0.0543 | 4.44 | 11 | 4,365 | 46,954 | 1,153 | 13 | 37 |
| ours, the same with ChangeSet behind ToolSearch | 36 | 36 | 0.0526 | 4.31 | 11 | 4,505 | 39,974 | 1,103 | 13 | 37 |

The last comparison before the two sentences (21:21 to 21:26; runs-final.tsv):
| arm | runs | solved | dollars a run | requests | plain input | written | read | output | wall s (median) | memory MiB (median) |
|---|---|---|---|---|---|---|---|---|---|---|
| ours, main 61068d4e2 | 36 | 36 | 0.0574 | 4.78 | 11 | 4,648 | 50,289 | 1,202 | 15 | 37 |
| OMP 19.8.6 | 36 | 36 | 0.0593 | 4.89 | 12 | 4,347 | 75,665 | 1,119 | 15 | 358 |

## Keys
Second key: 28.17 USD spent of 31. Third key: spent shown in ledger lines (tmp/R2/real/ledger-3.txt).

## Prompts six minutes apart (22:20 to 23:12; files pace-table.md, runs-pace.tsv)
One session of nine prompts for each harness, every prompt six minutes after the last one ended, the two side by side on one clock. Ours: 0.0573 a prompt, the session 0.5159, 9 of 9 solved; its first request reads the head (7,387 tokens) and writes 773. OMP: 0.1308 a prompt, the session 1.1770, 9 of 9 solved; its first request writes its head again each time (14,146 tokens, 0.0735).

Third key: 13.17 USD spent of 17.
