# Quicksilver and Mercury 2.0: is a harness better on a new foundation?

#### Technical report. Waleed Al Qusous. 2026-12-20.

## Summary

- Question. A harness is the program that runs an AI model as an agent that writes code. A harness uses a foundation: a language, a compiler and a runtime. Is a harness faster, and does it use less memory at a lower cost, when its whole foundation is new?
- Method. This report is one experiment. ~2,000 agents worked on this project, and at most 261 of them worked in the same hour (S10). The repository holds 9,643 commits from 120 hours (S0). The agents made Quicksilver, a programming language that agents write, with a compiler that builds itself from a seed and a runtime. They also made Mercury 2.0, a harness of 633,618 lines, as the new version of Mercury 1.1, which runs on TypeScript and Node.
- Finding. After one idle hour, all processes of the new harness used 24.8 MB, against 404.9 MB for the same harness on the old foundation (S15). With five more agents at work, they used at most 37.5 MB, against 903.0 MB (S15). The new harness showed its first screen in 27 ms, against 960 ms (S15). In four tasks, its main process used 27 to 165 MB, and the main process of opencode and of OMP used 302 to 425 MB (S3). In 36 repair tasks, one task cost 0.0527 USD with it, 0.0588 USD with OMP and 0.0750 USD with opencode (S16).
- Limits. Agents of the project made each measurement on 2026-12-19 or 2026-12-20. No outside group repeated them. No test compares Quicksilver with other languages. `test-design.md` gives that test, and the estimate of its model cost is 1,560 USD.

Each number has a source label, and section 5 gives its file and date.

## 1. The question

In this report, a harness is the program that runs an AI model as an agent that writes code. It sends the requests to the model, and it runs the tools that the model asks for. The foundation of a harness is its language, its compiler and its runtime.

- The three other harnesses in this report use a JavaScript runtime. Mercury 1.1 runs on Node. opencode 2.6.6 and OMP 19.8.6 are public harnesses from other authors, and each contains the Bun runtime (S3).
- Mercury 2.0 is native code from the Quicksilver compiler. On macOS it links only the system library (S3).
- The experiment compares the same harness on the two foundations. It also compares the new harness with opencode and OMP.

A model provider can use the experiment for three purposes:

- It is one measurement of what agents can do now (sections 2.4 and 2.5).
- The first commit is from 2026-12-15, and the code was not public before 2026-12-21 (S0). So no model with earlier training data has Quicksilver in it. A model reads the language from 68,129 tokens of reference text and from the code (S8). I infer this. It was not measured.
- The compiler gives an exact answer for each error. So a provider can measure how a model writes a language that is not in its training data (section 4.2).

## 2. Method

### 2.1 The language

Quicksilver makes one claim. A language that is made for agents lets agents write and repair a large program that no human reads. By a rule of the project, no human reads the code (`AGENTS.md`).

The rules are from `LANGUAGE.md` at commit eae57989b, with line numbers.

- One program. A program is one tree of files with no import and no comment (lines 83 and 190). The compiler reads forms of TypeScript, for example `export` and `===` (lines 83 and 115).
- Effects. A function reaches the system only through a named `door`, an interface that the language defines. Its declaration lists each door and each failure that it can produce (lines 141 and 199).
- Data. A value that a program passes or stores never shows a later update of the first value (line 100). A function can update a value of its caller only through a `mut` parameter (line 102). Shared state exists only in a door (line 290).
- Refusals. The compiler refuses a program with an error and says what to write, one line for each error (line 188).
- Contracts. A function can say what must be true when a program calls it. The compiler refuses the program when it can prove that the program does not obey this contract (line 181).
- Faults. The reference says that a fault in a concurrent job stops only that job (line 152). A fault in the main program stops the program with exit code 70.

The project has two more rules (`AGENTS.md`, lines 5 and 6). The repository contains no tests. When agents make the same error twice, the language gets a new refusal. Commit 8a119bb39 is an example.

### 2.2 The compiler

| part of the repository (S0) | files | lines |
|---|---|---|
| the compiler and its runtime, `compiler/` | 175 | 67,869 |
| the library, `library/` and `secure/` | 124 | 42,526 |
| Mercury 2.0, `mercury/` | 3,719 | 633,618 |
| other source, `editor/` and `quicksilver/` | 4 | 826 |
| all Quicksilver source | 4,022 | 744,839 |

- The seed is 51 files with 158,793 bytes. Three are binary files, for macOS arm64, Linux arm64 and Linux x86-64, and the other files are text.
- Each binary file has less than 1,600 bytes that are not zero (S0). The commit messages call these files "hand-typed" (commits 1efcebdee and b73d94386), and the repository holds no source text for them.
- `seed/build` starts from one binary file. Each program in the sequence builds the next program, and the last program is the compiler. The sequence uses no compiler from outside the repository.
- The compiler writes the machine code and the executable file itself. `compiler/targets.qk` lists six targets. This report has measurements from four of them: macOS arm64, Linux x86-64, Windows x86-64 and Windows arm64.
- When the source of the compiler changes, the new compiler builds itself one more time. `./build` stops if the two files are different (`library/builder.qk`, line 589).
- On a macOS machine with 8 GB, a new clone built in 74 s, and the compiler used at most 1,618 MiB of memory (S4).
- On the Mac mini of the project, with 48 GB, a new clone built in 36.3 s at commit b3dd24c0d. The compiler used at most 3,618 MiB of memory (S15).
- At commit 8306ab2e1, the maximum was 7,667 MiB, in the last step of `seed/build`. A change to `seed/build` then made that step smaller (S15).
- On Windows, a new clone at commit b3dd24c0d built from the seed in 80 s on an arm64 machine with 8 GB. On an x86-64 machine with 4 GB, which other runs used at the same time, it built in 605 s (S17).
- On each Windows machine, the new compiler was the same, byte for byte, as the compiler that the seed made. Mercury 2.0 then started (S17).

### 2.3 Mercury 2.0

- Mercury 2.0 is new code that agents wrote in Quicksilver. Mercury 1.1 is a TypeScript program that I made earlier.
- 314 of the 4,336 files in the repository are not Quicksilver source. They include a shell and grammars that Mercury 2.0 carries (`vendor/`).
- I decided that Mercury 2.0 does not include several parts of Mercury 1.1 (S4, report 5).

### 2.4 How the project ran

- I gave the goals and made the decisions. Agents wrote the code. The agents used Mercury as their harness.
- Each agent worked on its own branch, in its own copy of the tree. A program merged each branch into the main branch when the result built, with no other check. The repository has 3,140 of these merge commits, and their subjects give 250 different agent names (S0).
- On two user machines, an agent used Mercury 2.0 for its own tasks, with Mercury 1.1 beside it. One machine is a MacBook with 8 GB, and the other has Windows 10. The agent sent each fault as one dated report (S4, S5).
- The session files give the model of each reply (S10). Claude Opus 5.5 wrote 60.7% of the model replies, and GPT-6.3 Astra wrote 23.0%. Claude Fable 5.2 wrote 13.1%, Claude Mythos 5.2 2.3% and Claude Sonnet 5.5 0.8%.

| day (UTC) | 12-15 | 12-16 | 12-17 | 12-18 | 12-19 | 12-20 |
|---|---|---|---|---|---|---|
| commits (S0) | 1 | 1,158 | 434 | 3,805 | 2,107 | 2,138 |
| agents at work (S10) | 6 | 610 | 55 | 120 | 128 | 77 |
| model replies of the agents (S10) | 89 | 89,010 | 11,154 | 36,023 | 49,149 | 42,460 |

The commits end at 23:53 UTC on 2026-12-20, and the replies end at 20:26 UTC.

### 2.5 The size of the swarm (S10)

- ~2,000 agents worked on this project. The session files on this machine hold 2,034 of them. The files do not include the agents on the cloud machines and on the other machines. The true number is larger.
- At most, 261 agents worked in the same hour, on 2026-12-16 from 00:00 to 01:00 UTC. In the minute from 00:59 UTC, 192 agents wrote a model reply.
- An agent is at work between two of its replies when the time between them is 5 minutes or less. By this rule, the agents worked for 1,507 hours.
- The agents wrote 285,757 model replies. At the public API prices of the providers, the price of the tokens in all these replies is 55,927 USD (S8). The agents ran on subscriptions with a price for each month. So this number is not the cost to the project.
- 3,042 replies used an API key and not a subscription. At the same prices, they have a price of 578 USD.
- Earlier cost measurements on 2026-12-20 had a charge of 45.07 USD on an API key (S2). The cost measurements of section 3.4, with the groups before them, had a charge of 28.17 USD on a second API key (S16). After it, they had a charge of 13.17 USD on one more API key (S16).
- Machines from an outside provider built and ran the code on Linux and Windows. Their account received 38 USD in total. At 19:59 UTC, 9.07 USD of it was not used, and the machines use approximately 1 USD each hour (S11).
- These numbers include each session in which an agent worked in the Quicksilver tree, in a worktree or in another folder of the project. They also include the session files that moved to an outside disk on 2026-12-20.
- The agents on the two user machines keep their session files on those machines, so these numbers do not include them.

## 3. Finding

The measurements are from 2026-12-19 and 2026-12-20. Agents of the project made them. No outside group repeated them.

### 3.1 The same harness on the two foundations (S4, S12, S15)

On each user machine, an agent used the two versions as a user does. In Mercury, the main agent of a session can start more agents for parts of a task. The first table is from the MacBook.

| measurement | Mercury 2.0 | Mercury 1.1.10 |
|---|---|---|
| start to the first screen, seconds | 0.17 to 0.19 | 0.85 to 1.38 |
| keystroke to the screen, median | 1.5 to 2.6 ms | 5.1 to 12.5 ms |
| memory of all processes after one idle hour, MB | 62.6 | 424 |
| memory of all processes, with five more agents at work, MB | 70.2 | 529 |
| CPU use at rest with a language server, % of one CPU core | 1.32 | 2.22 |

Mercury 2.0 is lower in each row. The CPU row is from 22:59 UTC, with Mercury 2.0 at commit a61e76226, for 60 s after ten idle minutes (S4).

| measurement on the Windows machine, 20:14 UTC | Mercury 2.0 | Mercury 1.1.10 |
|---|---|---|
| start to the first screen, seconds | 0.7 to 0.9 | 2.3 to 2.5 |
| memory of all processes 30 s after a session starts, MB | 184 | 652 |
| keystroke to the screen, median | 67 ms | 66 ms |

- Mercury 2.0 was at commit eb3d891cb. Each time in the first row includes up to 0.5 s to read the screen.
- Windows updates the screen only in steps of approximately 16.7 ms. So the keystroke row shows no difference between the two versions.

The last table is from the Mac mini of the project, with 48 GB, and Mercury 2.0 at commit d11aba683 (S15). A program ran the two versions in pairs: 20 starts with a new profile, 4 sessions with 20 keystrokes and one message, and 3 sessions with five more agents. One of these 3 sessions then stayed idle for one hour. Each time cell is the median, with the range where the table gives one. Other programs used the machine at the same time.

| measurement on the Mac mini, 21:56 to 22:57 UTC | Mercury 2.0 | Mercury 1.1.9 |
|---|---|---|
| start to the first screen | 27 ms (22 to 111) | 960 ms (830 to 4,931) |
| start to the first prompt | 71 ms (61 to 266) | 1,026 ms (891 to 4,989) |
| keystroke to the screen, median of 80 | 0.7 ms | 2.8 ms |
| message sent to its row on the screen | 1.8 ms | 31.0 ms |
| message sent to the last change on the screen | 107 ms (90 to 1,204) | 630 ms (302 to 2,961) |
| memory of all processes at start, two sessions, MB | 20.9 and 23.5 | 814.6 and 797.2 |
| memory of all processes with five more agents at work, maximum, MB | 36.5 and 37.5 | 903.0 and 864.5 |
| CPU use in ten idle minutes after five more agents stopped, % of one CPU core | 0.31 | 0.91 |
| memory of all processes after one idle hour, MB | 24.8 | 404.9 |
| CPU use in the idle hour, % of one CPU core | 0.40 | 0.90 |

The row for ten idle minutes is from commit b3dd24c0d, at 23:15 UTC. In that run, all processes of Mercury 2.0 reached at most 72.5 MB in the first seconds, when one process installed a package. Mercury 1.1 reached at most 864.4 MB (S15).

### 3.2 Time and memory beside two other harnesses (S3)

A local server gave the same fixed answers to each harness. So the numbers show the harness and not a model. Each cell is the median of five runs, and the time cells also give the range.

The measurement was on 2026-12-20 from 20:52 to 20:55 UTC, with Mercury 2.0 at commit 7283f9671. Other programs used the machine at the same time.

| measurement | Mercury 2.0 | Mercury 1.1.9 | opencode 2.6.6 | OMP 19.8.6 |
|---|---|---|---|---|
| repair task, 7 steps, seconds | 1.04 (0.92-1.13) | 2.15 (2.00-2.63) | 1.75 (1.45-2.01) | 0.74 (0.65-0.81) |
| task with 20 steps, seconds | 1.36 (1.16-1.63) | 3.30 (2.70-3.65) | 2.07 (1.72-2.49) | 0.75 (0.71-1.04) |
| ten shell commands, seconds | 0.71 (0.49-0.73) | 2.62 (1.75-3.79) | 1.59 (1.33-1.88) | 0.70 (0.51-0.78) |
| one short answer, seconds | 0.23 (0.17-0.55) | 0.80 (0.72-1.06) | 0.76 (0.65-1.01) | 0.28 (0.27-0.48) |
| repair task, maximum memory in MB | 141 | 303 | 390 | 351 |
| task with 20 steps, maximum memory in MB | 165 | 313 | 425 | 365 |
| ten shell commands, maximum memory in MB | 30 | 310 | 393 | 362 |
| one short answer, maximum memory in MB | 27 | 277 | 352 | 302 |

- Each step of a task is one request. Mercury 2.0 and opencode also sent one more request in each run (`speed-main/results.txt`).
- Memory is the maximum for the main process of each harness. Mercury 2.0 used 27 to 165 MB, and the other harnesses used 277 to 425 MB.
- For one short answer, each harness on a JavaScript runtime used 277 MB or more. I read this as a fixed cost of the runtime and of the code that it loads. The experiment did not measure the reason.
- Mercury 2.0 had a lower median time than Mercury 1.1 and opencode in each row.
- OMP had a lower median time than Mercury 2.0 for the repair task and for the task with 20 steps, and the ranges do not overlap. In the two other rows, the ranges overlap.

### 3.3 Use of other applications (S14)

Mercury 1.1 and Mercury 2.0 can use the other applications of a machine as a user does. They take screenshots, click buttons and enter text. A test application shows rows, and each row has a button. A local server gave the same fixed answers to the two versions, so the times show the harness and not a model.

| measurement | system | Mercury 2.0 | Mercury 1.1 |
|---|---|---|---|
| one click on a button | macOS, Mac mini | 97.7 ms | 960.3 ms |
| 20 clicks in one call | macOS, Mac mini | 400.5 ms | 5,754.6 ms |
| time between two clicks, median | macOS, Mac mini | 14.2 ms | 242.7 ms |
| five steps | macOS, Mac mini | 916 ms | 7,754 ms |
| 200 clicks, one on each row, median of five pairs | macOS, MacBook | 1.78 s | 201.59 s |
| five steps | Windows on arm64 | 4,768 ms | 6,560 ms |
| five steps | Windows on x86-64 | 21,453 ms | 37,760 ms |
| one click on a button | Linux | 136.6 ms | 413.8 ms |
| 20 clicks in one call | Linux | 413.1 ms | 502.0 ms |
| time between two clicks, median | Linux | 12.9 ms | 4.0 ms |
| one screenshot | Linux | 463.3 ms | 182.1 ms |
| three screenshots and one click | Linux | 1,311 ms | 1,398 ms |

- In the five steps, Mercury finds the tool and takes a screenshot of a window. Then it clicks one button, clicks 20 buttons in one call and moves a window to the front.
- Each row is from one pair of runs on 2026-12-20, from 00:07 to 04:48 UTC, except the row with 200 clicks. The two versions ran on the same machine, one after the other. `desktop/runs.txt` gives the commit of each run.
- The row with 200 clicks is from five pairs on the MacBook with 8 GB, from 22:25 to 22:46 UTC, with Mercury 2.0 at commit a61e76226 and Mercury 1.1.10. Its time is from the first to the last request to the model.
- In this task, the answers for Mercury 1.1 made one call for each row, so it sent 206 requests in each pair. The answers for Mercury 2.0 used one sequence with a step that clicks 200 times, so it sent 8 requests.
- Mercury 1.1 can also send many separate clicks in one call. These pairs did not measure that. In each pair, the time of Mercury 1.1 was 107.1 to 139.5 times the time of Mercury 2.0.
- On Linux, Mercury 2.0 took more time for one screenshot and between two clicks.
- OSWorld is a public test of how an agent uses applications on a screen. On 2026-12-19, Mercury 2.0 did five of its public tasks on Linux. A local server gave the actions as fixed answers. In each task, Mercury 2.0 entered one command in a terminal window.
- The check of each task gave 0 before the run and 1 after it. So the tools of Mercury 2.0 did the actions, but no model chose them.

### 3.4 Cost beside OMP and opencode (S16)

The tasks are 12 repair tasks in public Python libraries. Each task has incorrect lines that the tests of the library find. The model was Claude Opus 5.5 with the effort set to high, through the API of its provider. The cost of a run is from the usage that the provider reported for its requests.

| measurement, mean of 36 runs | Mercury 2.0 | OMP 19.8.6 | opencode 2.6.6 |
|---|---|---|---|
| USD for one task | 0.0527 | 0.0588 | 0.0750 |
| USD for one task, in each group of 12 runs | 0.0535, 0.0499 and 0.0546 | 0.0584, 0.0589 and 0.0591 | 0.0760, 0.0773 and 0.0718 |
| tasks repaired | 36 of 36 | 36 of 36 | 36 of 36 |
| requests for one task | 4.42 | 4.94 | 6.08 |
| tokens read from the cache for one task | 41,361 | 76,244 | 52,234 |
| tokens written to the cache for one task | 4,431 | 4,121 | 8,100 |
| tokens of output for one task | 1,111 | 1,145 | 1,231 |

- The three harnesses ran side by side, three times on the 12 tasks, on 2026-12-20 from 21:56 to 22:00 UTC. Mercury 2.0 was at commit d11aba683.
- On commit b3dd24c0d, the fixed start of the first request is the same, byte for byte, as on commit d11aba683. The fixed start holds the tools, the system text and the reminders that do not change (S16).
- Before the first group, one request put the fixed start of the requests of each harness in the cache of the provider.
- The cost of one task was 10% lower with Mercury 2.0 than with OMP, and 30% lower than with opencode. The highest group of Mercury 2.0 was lower than the lowest group of OMP.
- In each run, opencode sent one more request, for the title of the session.
- At 21:21 UTC, on commit aa47483a3, a measurement of the same kind gave 0.0574 USD for Mercury 2.0 and 0.0593 USD for OMP. Mercury 1.1 was not in these measurements.
- Earlier on 2026-12-20, 12 groups of 12 runs used older or changed builds of Mercury 2.0. In them, one task cost 0.0633 to 0.0745 USD. In 8 groups with OMP, it cost 0.0561 to 0.0666 USD.

In a second measurement, each harness had one session of 9 prompts at the same time. Each prompt started 6 minutes after the previous prompt ended.

| measurement, one session of 9 prompts with 6 minutes between them | Mercury 2.0 | OMP 19.8.6 |
|---|---|---|
| USD for one prompt | 0.0573 | 0.1308 |
| USD for the session | 0.5159 | 1.1770 |
| tasks repaired | 9 of 9 | 9 of 9 |
| tokens written to the cache by the first request of a prompt | 773 | 14,146 |
| tokens read from the cache by the first request of a prompt | 7,387 | 0 |

- The session ran on 2026-12-20 from 22:20 to 23:12 UTC, with Mercury 2.0 at commit d11aba683.
- After each wait of 6 minutes, the first request of Mercury 2.0 read its fixed start from the cache. OMP wrote its fixed start to the cache again for each prompt.

### 3.5 The user machines (S4, S5)

S4 and S5 give each report that the agents on the two user machines sent up to 19:14 UTC, with its repair and its second run where there was one. The Windows machine has an `Intel Core i7-4720HQ` CPU.

### 3.6 Two more measurements (S6, S7)

- Three loops ran on Linux x86-64 as Quicksilver programs and as C programs with `gcc -O2`. The Quicksilver programs took 1.55, 4.1 and 12 times as long. The arm64 programs were not measured.
- A local server gave fixed answers for one hour. Its answers made each session replace its conversation with a summary approximately 5 times each minute. The live memory of the process that runs the sessions (`runner`) increased by 0.16 MiB each minute with one session. With one session and 15 more agents, it increased by 0.30 MiB each minute. After later repairs, this was not measured again.

## 4. Limits

### 4.1 What was not measured

- No outside group repeated the measurements.
- No test compares Quicksilver with other languages. Section 4.2 gives the design.
- The subscriptions have a price for each month, so the cost of each agent was not measured. Section 2.5 gives the price of their tokens at the public API prices.
- The model that wrote each commit is not in the repository.
- This report has no data from a user outside the project.
- Section 3.2 gives the memory of one process. Only section 3.1 gives all processes.
- On the Windows machine, memory with more agents at work was not measured.
- No model did the public tasks of OSWorld. The full set of 369 tasks was not run.
- Section 3.4 measured the cost with one model of one provider. The cost with the models of other providers was not measured.
- No user machine has Linux. On Linux, this report has only the measurements of section 3.3 and the log of a check program (S9). The check program built a commit, started Mercury 2.0 and gave it one prompt. 7 checks passed, 1 failed, and 19 stopped with an error in the check.

### 4.2 The test that is not run

The experiment has one case and no control for the language. A second test compares Quicksilver with TypeScript, Rust, Python and Go, and it asks three questions. In Quicksilver, do more programs from a model pass the tests? Is the cost lower? Is the risk lower?

- 60 new tasks, with the same hidden tests for all five languages. Four models from three providers. Three attempts for each task, language and model. That is 3,600 runs.
- The rules for a result are fixed before the first run. The result is published in each case: Quicksilver wins, another language wins, or the test shows no difference.
- The estimate of the model cost is 1,560 USD, with a range from 780 to 3,120 USD (S8). The test was not run.

## 5. Sources

Each file is in the folder `evidence/` next to this report, except for S0.

- S0: the repository at commit eae57989b, 2026-12-20 23:53 UTC. `gitfacts.sh` prints each number, and `gitfacts-eae57989b.txt` holds its output.
- S1: `scoreboard.md`, 2026-12-20. It gives cost and time for four harnesses, with the method.
- S2: the eight `cost-runs` logs, `cost-groups.py`, `cost-groups.txt`, `cost-runner.py` and `cost-total.txt`, 2026-12-20. They give each run, the cost of each group of 12 runs, and the total cost. `cost-runs-m1.log` holds the 12 runs on the main branch at commit 4087d3215.
- S3: `speed-main/summary.txt`, 2026-12-20 20:55 UTC, Mercury 2.0 at commit 7283f9671. `speed-main/results.txt` holds each run, and `speed-main/measure.sh` and `speed-main/run.py` are the method. `runtimes.txt` shows the runtime of each harness.
- S4: the macOS user machine, 2026-12-20 19:14 UTC, in `field-air.md`. `field-closures.txt` holds the answer to report 24, and `field-air-rest.md` holds the CPU row of 22:59 UTC.
- S5: the Windows user machine, 2026-12-20 19:14 UTC, in `field-windows.md`. `field-commit.txt` gives the commit of S4 and S5.
- S6: `language-speed.md`, 2026-12-20, compiler at commit 495825dc2.
- S7: `memory-one-hour.tsv`, 2026-12-20, commit 317963969.
- S8: `reference-tokens.txt`, `prices.txt`, `test-cost.py` and `test-cost.txt`, 2026-12-20. They hold the number of tokens in the reference, the prices, and the cost estimate for the test.
- S9: `main-linux.log`, 2026-12-20 from 01:34 to 02:42 UTC, Linux x86-64.
- S10: `swarm-table.txt`, 2026-12-20 20:44 UTC. `swarm-count.py` read the session files of each Mercury profile on this machine and on the outside disk, and `swarm-table.py` made the table. The session files stay on this machine, and no conversation is in the folder.
- S11: `rentals.txt`, 2026-12-20 20:19 UTC, from the holder of the account for the machines.
- S12: the Windows user machine, 2026-12-20 20:15 UTC, in `field-windows-numbers.txt`. `field-windows-numbers-commit.txt` gives its commit.
- S13: `mythos-table.txt`, 2026-12-20 20:41 UTC. `mythos-rule.py` uses the rule of 2026-12-18 again on the same folders, and `mythos-table.py` made the table.
- S14: `desktop/runs.txt`, 2026-12-20. It gives the run folder and the commit of each row in section 3.3. The folder `desktop/` also holds the table of each run.
- S15: the folder `mac-mini/`, 2026-12-20 22:08 UTC, Mercury 2.0 at commit d11aba683. `mac-mini/README.txt` gives the file of each row, the method and the run folders.
- S16: `cost-night/runs-three.tsv`, 2026-12-20 22:00 UTC, Mercury 2.0 at commit d11aba683. It holds each run of the first table in section 3.4, and `cost-night/runs-pace.tsv` holds each prompt of the second. `cost-night/runs-final.tsv` and `cost-night/runs-before-final.tsv` hold the earlier runs, `cost-night/method/` holds the method, `cost-night/ledger.txt` holds the charge, and `cost-night/head-sentence/` holds the comparison of the fixed start.
- S17: the folder `windows-seed/`, 2026-12-20 23:23 UTC, commit b3dd24c0d. It holds the result and the log of each build on Windows.
