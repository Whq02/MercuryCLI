# Scoreboard: ours beside opencode and OMP (20 Dec 2026, R2)

Ours: main 06fbf03c2, `quicksilver run PROMPT --sovereign`. Today's: Mercury 1.1.9, `mercury run --model --sovereign`. opencode **2.6.6** (GitHub release of 20 Dec 07:28Z, `opencode run -m --auto`). OMP **19.8.6** (omp.sh install, signed binary, `omp -p --model`). All four on the Anthropic Messages wire with model `claude-sonnet-4-6`, each in its own scratch home with a dummy key, against one stand-in model that plays the same task step by step through each harness's own tools. No spend.

Correction to the first screen (14:42): it had opencode 1.19.6, the newest on npm (`opencode-ai`, last published 17 Nov). opencode's own releases are at 2.6.6; npm is stale. 2.6.6 is much leaner and faster than 1.19.6 (first request 5,979 tokens against 6,998; the bug fix in 1.2 s against 4.2-5.1 s), so ours' gap to opencode is larger than the first screen said. Every opencode number below is 2.6.6.

Tools: `tmp/R2/score/` under the scratch root: `standin.py` (the model), `run.py HARNESS SCRIPT NAME [--home KEPT]`, `analyze.py RUN...` (tokens and cache), `timeline.py RUN...` (time by step), `given.py RUN_A RUN_B` (two first requests part by part). Runs: `tmp/R2/score/runs/`.

## 1. Cost on the wire

Tokens by the o200k table (one ruler for all, not the provider's count). Cache by Anthropic's rule from each request's own cache marks. Dollars at the price sheet read on platform.claude.com/docs/en/about-claude/pricing on 20 Dec (per million: Sonnet 4.6 in 3, out 15, cache write 3.75, hit 0.30; Opus 5.5 4 / 20 / 5 / 0.20; Fable 5.2 8 / 40 / 10 / 0.20).

### One bug fix (7 model requests: test, read, read, grep, edit, test, answer)

| | ours | today's | opencode 2.6.6 | OMP 19.8.6 |
|---|---|---|---|---|
| requests in the task | 7 | 7 | 8 (a title call on claude-haiku-5-5 first: 466 in, 16 out) | 7 |
| first request, input tokens | 7,875 | 8,456 | 5,979 | 9,023 |
| of it: system prompt | 1,825 | 1,822 | 2,886 | 3,286 |
| of it: tool schemas | 4,953 (10 tools) | 5,131 (the same 10) | 3,058 (12 tools) | 5,630 (11 tools) |
| of it: first user message | 1,097 (the prompt is 22) | 1,503 | 35 | 107 |
| grown by the six tool steps | +1,259 | +1,271 | +1,113 | +1,001 |
| input tokens, whole task | 60,000 | 64,105 | 46,657 | 67,029 |
| read from cache | 50,866 | 54,378 | 39,099 | 57,005 |
| written to cache | 9,134 | 9,727 | 7,558 | 10,024 |
| plain (uncached) input | 0 | 0 | 0 | 0 |
| output tokens (the same scripted answers in each tool's own argument form) | 436 | 436 | 443 | 400 |
| dollars at Sonnet 4.6 prices | 0.0561 | 0.0593 | 0.0467 | 0.0607 |
| dollars at Opus 5.5 prices | 0.0646 | 0.0682 | 0.0545 | 0.0695 |
| dollars at Fable 5.2 prices | 0.1190 | 0.1256 | 0.1011 | 0.1276 |

Ours is 18-20% over opencode, 5% under today's and 7% under OMP on this task.

### A longer task: three bugs in a 900-line project (20 model requests: 5 whole-file reads, 4 edits, 6 test and git commands, 2 greps, a listing, the answer)

| | ours | today's | opencode 2.6.6 | OMP 19.8.6 |
|---|---|---|---|---|
| requests | 20 | 20 | 21 (the title call) | 20 |
| input tokens, whole task | 333,773 | 345,762 | 296,380 | 300,531 |
| written to cache | 26,795 | 27,415 | 25,333 | 21,644 |
| output tokens | 1,268 | 1,268 | 1,263 | 1,154 |
| what the nineteen steps add to the conversation | 18,927 | 18,966 | 18,890 | 12,622 |
| dollars at Sonnet 4.6 prices | 0.2116 | 0.2173 | 0.1953 | 0.1821 |
| dollars at Opus 5.5 prices | 0.2207 | 0.2261 | 0.2061 | 0.1871 |
| dollars at Fable 5.2 prices | 0.3801 | 0.3885 | 0.3581 | 0.3184 |

Ours is 6-8% over opencode and 16-19% over OMP here, 2% under today's. Against opencode the steps are level (18,927 against 18,890) and the whole gap is the head, resent twenty times: 7,868 tokens against 5,977. Against OMP the gap is what a Read returns.

What each step adds (the call and its result, tokens):

| step | ours | today's | opencode 2.6.6 | OMP |
|---|---|---|---|---|
| `ls -R` (40 lines) | 152 | 157 | 113 | 131 |
| grep, 4 hits | 154 | 154 | 245 | 167 |
| grep, 5 hits | 164 | 164 | 188 | 165 |
| test run, 40 lines of failures | 490 | 490 | 488 | 501 |
| test run, 30 / 20 / 6 lines | 351 / 220 / 99 | 351 / 220 / 99 | 348 / 216 / 93 | 362 / 231 / 109 |
| Read of a 127-line test file | 1,145 | 1,143 | 1,098 | 874 |
| Read of a 298-line module (1,830 tokens as it lies on disk) | 2,922 | 2,922 | 3,022 | 1,780 |
| the same file read again after an edit | 2,923 | 2,923 | 3,022 | 1,780 |
| Edit of one line | 242-276 | 251-285 | 116-145 | 140-177 |
| `git diff`, 60 lines | 504 | 504 | 499 | 515 |
| `git status` | 89 | 89 | 83 | 99 |

### Where ours loses, by line

Against opencode 2.6.6 (the head, 7,875 tokens against 5,979):
- **the six file and shell tools: 2,516 tokens against 1,497.** Read 656 against 215, Grep 547 against 295, Bash 529 against 353 (`shell`), Edit 558 against 346, Write 112 against 127, Glob 114 against 161. The weight is in the field texts (Read's schema 486, Grep's 497, Edit's 481 tokens).
- **tools beyond those six: 2,437 against 1,561.** Ours: CrewBoard 1,084, ChangeSet 841, Eval 365, ToolSearch 181 (and the rest deferred). opencode: subagent 534, question 357, execute 286, webfetch 196, skill 104, websearch 95.
- **the first user message: 1,097 against 35.** Four reminder blocks ride before the prompt: the deferred tool list (305), the MCP server instructions (64), the working set with the skill list (569), environment and date (35). opencode sends the prompt alone.
- ours wins the system prompt: 1,825 against 2,886 (opencode's holds its code-mode manual, 2,377).
- **the Edit result: about 270 tokens a step against 135.** Ours returns the changed lines read back with their numbers and an anchor, so the next edit needs no Read; opencode returns one sentence.
- level or ahead: Read (2,922 against 3,022 for 298 lines), Grep (154 against 245), shell results (level), no title call.

Against OMP 19.8.6:
- **Read: OMP returns 1,262 tokens for a file that is 1,830 on disk; ours returns 2,233, opencode 2,573.** OMP prints no line numbers and elides the bodies of functions it judges alike (`…`, then `[…108ln elided; re-read needed ranges, e.g. app/pricing.py:6-8,14-16]`). Ours prints every line with its number and a tab, then an anchor line. So a whole-file Read costs ours 22% over the file, opencode 40% over, OMP 31% under. Whether that leaner Read costs OMP solved tasks is part 3's question.
- ours wins the head (7,875 against 9,023) and is ahead on short tasks.

### Ours beside today's: what the model is given in the first request (Messages wire, headless)

The whole comparison, block by block with the changed lines: `wave3/research/scoreboard-given-block.md`.
- System prompt: the same text. Two lines differ by the run: the memory folder's path and the last commit's hash.
- Tools loaded: the same ten in the same order (Bash, Glob, Grep, Read, Edit, Write, Eval, ChangeSet, CrewBoard, ToolSearch). Seven are smaller in ours' controlled English, three are larger:

| tool | today's | ours | |
|---|---|---|---|
| Bash | 564 | 529 | |
| Glob | 125 | 114 | |
| Grep | 595 | 547 | |
| Read | 722 | 656 | |
| Edit | 629 | 558 | |
| Write | 126 | 112 | |
| ToolSearch | 217 | 181 | |
| Eval | 325 | 365 | larger: the description is 148 against 112; its `py` line named the pinned Python by its whole home path (fixed, 8d5239e16: `Python 3.14.10 (python3)`) |
| ChangeSet | 817 | 841 | larger: the schema's field texts are 677 against 645 |
| CrewBoard | 1,067 | 1,084 | larger: the schema's field texts are 993 against 967 |

- Deferred tool list: 305 against 425. Ours has no ApolloReview, no ProviderSearch and none of the nine craft tools; the one-line hints are the controlled-English ones.
- MCP server instructions: 64 against 168. The three craft servers are not in ours.
- Skill list: 569 against 746. The three craft skills are not in ours; the thirteen others carry the controlled-English descriptions.
- Environment and date: equal. The prompt: equal.
- Request fields: equal (`thinking` adaptive, `output_config.effort` medium, `max_tokens` 128000, two cache marks).

### Tools outside the coder's set: what loading each costs

The coder's set (Bash, Read, Edit, Write, Grep, Glob, ToolSearch) is loaded on every wire. For the others, the saving if deferred is the tool's tokens on every request, less about 10 for its line in the deferred list:

| tool | tokens a request | loaded today | a real model shown to reach it when deferred |
|---|---|---|---|
| CrewBoard | 1,084 | yes | not yet run (part 3's real calls can show it: a crew task after a solo start) |
| ChangeSet | 841 | yes | not yet run |
| Eval | 365 | yes | not yet run |
| the 38 deferred tools | 305 for the whole list | deferred | this session's own lead and crew load them through ToolSearch daily; no counted run yet |

## 2. Speed and memory (this mac, warm home, seconds; the stand-in answers at once, so this is the harness's own time)

| | ours | today's | opencode 2.6.6 | OMP 19.8.6 |
|---|---|---|---|---|
| launch to first model request | 0.14-0.29 | 1.1-1.4 | 0.54-0.59 (its title call; the task's first request follows at once) | 0.30-0.51 (1.37 once) |
| one trivial shell call, in a ten-call turn | 0.029 | 0.09 | 0.06 | 0.008 |
| ten shell calls and the answer, whole process | 0.54-0.91 | 3.2-4.8 | 1.36 | 0.80 |
| Read of a small file | 0.02-0.07 | 0.03-0.04 | 0.03 | 0.005 |
| Grep | 0.02-0.04 | 0.03-0.06 | 0.03-0.04 | 0.004-0.05 |
| Edit of a .py file (first in the session, then each next) | 0.61-1.04, then 0.31 | 0.37 first | 0.15, then 0.07 | 0.004-0.015 |
| four edits and the answer, whole process | 1.92 | 3.53 | 1.29 | 0.37 |
| the bug fix, whole process | 2.40-2.49 | 3.1-5.1 | 1.21-1.23 | 1.52-3.71 |
| the 20-request task, whole process | 2.77 | 3.33 | 2.31 | 1.56 |
| the bug fix in a fresh home (first run ever) | 8.9-20.3 (16.8 of it after the Edit) | 16.0 | 2.4 | 3.3 |
| process end after the last answer | 0.05-0.68 | 0.05-0.85 | 0.11-0.27 | 0.04-2.06 |
| peak memory of the harness's own process, ten shell calls | 29 MB | 309-317 MB | 385 MB | 327 MB |
| peak memory, the bug fix | 143 MB (786 MB in a fresh home) | 300-311 MB | 374-385 MB (598 MB fresh) | 325 MB (727 MB fresh) |

Ours wins launch, the ten-call turn and memory against everyone. Ours loses these lines:
- **Edit: 0.31 s a step (0.6-1.0 s the first of a session) against opencode's 0.07 and OMP's 0.005.** After a write ours waits for the language server's report on the file (Pyright here). opencode 2.6.6 and OMP did not wait for one in their scratch homes. On a task with edits this is the whole of ours' loss on the clock: the bug fix takes ours 2.4 s and opencode 1.2 s.
- **the first Edit ever in a home: 8-17 s.** The language packs are laid out on first use.
- **a shell call: 29 ms against OMP's 8 ms.** OMP runs its own bash in process; ours starts a shell for each call. (opencode 60 ms, today's 90.)
- **a small Read: 20-70 ms against OMP's 5 ms.** (opencode 30 ms.)
- **process end: up to 0.68 s after the answer** on the runs with an Edit.

## 3. On the real wire (20 Dec, Opus 5.5 at effort high, a real key, 42 dollars)

How: `tmp/R2/real/` under the scratch root. `relay.py` stands in front of api.anthropic.com, holds the key (no harness and no file does), records every request and answer with the provider's own `usage`, prices it, and refuses past a ceiling. `real.py ARM TASK NAME` runs one arm on one task; `stage.py` a pass; `tally.py` the tables. Twelve tasks (`make_tasks.py`): real Python libraries at pinned tags (idna, xmltodict, toolz, cachetools, tomli, sortedcontainers, schema, parse, tabulate) with wrong lines put into function bodies, each caught by the library's own tests; four of them harder (three files, a rename across a package, a bug far from its test in a 2,646-line file, an edit among eight alike lines). Solved: the tests pass and no test changed. Each run is a new session in a new directory, started inside the cache life of the run before it. Ours on the first-party form (through the driver's TLS front) unless said.

### Solved
Every arm solved every task in every pass (36 of 36), but for one run of ours' main + mark that fixed one of toolz's two bugs. These tasks do not separate the harnesses on capability; Opus 5.5 needs 3 to 10 requests and 10 to 45 seconds for each.

### Dollars a run (36 runs an arm: 12 tasks, 3 passes)

| arm | dollars a run | against OMP | requests | written | read | output |
|---|---|---|---|---|---|---|
| OMP 19.8.6 as it ships | 0.0585 | | 170 | 164,921 | 2,568,477 | 38,369 |
| OMP with a plain Read (`read.summarize.enabled false`) | 0.0594 | +2% | 177 | 161,091 | 2,701,943 | 39,537 |
| opencode 2.6.6 | 0.0786 | +34% | 225 | 316,204 | 1,953,250 | 44,330 |
| ours, main of the morning (12 runs, gateway form) | 0.1058 | +81% | 40 in 8 | 110,084 in 8 | | |
| ours + the tool mark | 0.0818 | +40% | 180 | 308,309 | 1,917,453 | 50,900 |
| ours + the mark + the lean head | 0.0789 | +35% | 179 | 302,384 | 1,595,393 | 50,460 |
| ours + the mark + the layout | 0.0636 | +9% | 176 | 190,841 | 1,953,741 | 47,091 |
| ours + the mark + the lean head + the layout | 0.0666 | +14% | 182 | 205,471 | 1,790,208 | 50,589 |

The last two differ by less than the spread between passes.

### The first request of a session (a warm start in a new directory)

| | written | read | dollars |
|---|---|---|---|
| ours, main of the morning | 9,268 | 0 | 0.0465 |
| ours + the tool mark | 3,879 | 5,681 | 0.0236 |
| ours + the mark + the layout | 893 (567 for "say hello") | 8,696 | 0.0091 |
| ours + the mark + the lean head + the layout | 892 | 7,152 | 0.0087 |
| opencode 2.6.6 | 3,807 | 5,414 | 0.0219 |
| OMP 19.8.6 | 526 to 1,300 | 13,598 | 0.0072 to 0.0086 |

The cause of the morning's 81%: ours marked the cache at the end of the system block and at the last message only, and the system block named the working directory in its middle. So a session in another directory wrote its whole head again at 1.25 times the input price, where OMP and opencode read theirs back at a twentieth. In the same directory ours did read it back (7,266 read).

What changed, in order:
1. The tool mark (on main, 9294b3cc4): a cache mark on the last loaded tool.
2. The lean head (on main, R3's): shorter texts for the six file and shell tools, ChangeSet, ToolSearch, the skill list and the deferred list. 36 of 36 with it; nothing lost.
3. The layout (r2-L, on the lane): what is constant comes first. The working directory and memory sections are of the session's life; on the Messages wire the session's lines leave the system array and arrive in the first message as one reminder, after the deferred tool list, the MCP server lines and the skill list, which close with a cache mark. The system text is the same bytes in every directory. No word added or dropped. Asked with no tool allowed, the model names its working directory, scratchpad, memory folder and branch exactly from the first message (runs know1-T, know1-S), and writes a helper into its scratchpad when told to (know2).

### What is left to OMP after the layout (0.18 dollars in 36 runs)
- output: +0.17. Ours 47.1k tokens, OMP 38.4k. By part (ours main + mark against OMP, 36 runs): thinking 29.5k against 21.7k; call arguments 43k characters against 27k (shell commands 26.5k against 13.1k: ours' model runs 120 to 130 shell calls where OMP's runs 70, and reaches Read 8 to 15 times and Grep 7 to 16 where OMP's reaches read 44 and grep 31); final answers 36k characters against 31k.
- writes: +0.13 (191k against 165k). After the first request ours writes 1,222 tokens a request and OMP 880. In it: the language server's report after an edit (26 reports in 36 runs, about 310 tokens each, listing faults on lines the edit did not touch); one "Removed session variables" line a session; larger shell results (the model reads and searches through the shell).
- reads: -0.12 (OMP resends a 14k head).

### Arms that answer a question
- OMP's folded Read: 0.0585 against 0.0594 with it off, same solved, 170 against 177 requests. The real model reads a whole file 3 times in 36 runs; it greps and reads ranges. The fold is not what makes OMP cheap.
- The file tools saying "absolute or relative to the working directory" (36 runs): 31 of 31 file calls relative, no wrong file, no tool error, output 48.3k against 50.6k. The paths alone are 600 tokens.
- Bash's text naming Read, Grep and Glob (36 runs): Grep 7 to 18 calls, shell 130 to 119, dollars 2.45 against 2.40. No saving.
- The one-hour cache life on the head's marks: the first write costs 0.069 where the five-minute life costs 0.043; a session 510 seconds after the last touch then read the head (8,601 tokens) and wrote 603, 0.0049 dollars, where the five-minute life writes the head again (0.046). Every harness here asks for five minutes today.
- A lead with two crewmates in worktrees (run crew1-Q): the second crewmate reads the first one's head (8,344 read, 1,637 written). The first crewmate of a session writes its head (9,947).

### The attended window's first request ("Say hello in one word.", the provider's own token counter)

| | whole | tools | system | first message |
|---|---|---|---|---|
| today's 1.1.10 | 13,619 | 7,866 (11 loaded) | 2,412 | deferred list 1,529 · MCP 256 · working set with skills 1,399 · environment 50 |
| ours, the morning's main | 11,117 | 6,039 (10 loaded) | 2,579 | deferred list 1,365 · MCP 96 · skills 882 · environment 50 |
| ours, main now (lean head, tool mark, layout) | 9,074 | 4,989 (10 loaded) | 1,842 | deferred list 781 · MCP 96 · skills 459 · the session's lines 751 · environment 50 |
| opencode 2.6.6 | 9,065, and a title call on Haiku of 622 | 4,819 (12) | 4,232 | the prompt alone |
| OMP 19.8.6 | 17,606, and two side calls on Opus of 679 and 644 | 10,887 (13) | 6,620 | a date and directory line, 88 |

Today's and ours through `drive NAME KEYS --face --tls` (runs R2-att1, R2-att2: `loop-t.jsonl`, `loop-o.jsonl`); the rivals' windows in a pty on the stand-in (`tmp/R2/score/tui.py`, runs att-oc2, att-omp). At a warm start in a new directory ours writes about 810 of its 9,074 (the session's lines, the environment, the prompt). OMP's window loads 3,600 tokens more than its `-p` run.

### Where ours' output goes (36 runs, main + mark + layout against OMP, the provider's counter)

| | ours | OMP |
|---|---|---|
| output tokens | 47,091 | 38,369 |
| shell command text | 13,841 (125 commands) | 7,399 (70) |
| all other call arguments | 6,218 | 6,816 |
| final answers | 12,849 | 11,590 |
| thinking | 12,912 | 11,568 |
| words between calls | 1,271 | 996 |

Ours' model runs the tests 93 times where OMP's runs them 67, `git diff` and `git status` 33 times against 2, and greps and reads through the shell 63 times against 10. A shell command is 111 tokens in ours and 106 in OMP: the extra is the number of commands.

### The one-hour head (on main; the rule as it stands since 17:05)
At api.anthropic.com the head's three marks (tools, system, constant reminders) ask for one hour, on a key and on a subscription alike; the conversation's mark asks for five minutes; through a gateway every mark asks for five minutes. The cache clock that chose a life by sign-in, session class and past pauses is removed (`requestParams.headCacheControl` is the whole rule). Measured on a key: first write of the head 0.060 dollars where five minutes cost 0.039; a session 318 seconds after the last touch read 7,152 and wrote 560 (0.0044 dollars). On a subscription the cost of an hour's write against the usage window is not read yet (Anthropic's caching page does not say); the field machine's meter is that look.

### The layout on every road (on main 17:23)
The session's lines ride as one reminder in the first user message after the constant reminders on every road, and a prompt's reminders go out before the prompt (ours sent the prompt first on every road but Messages; today's sends reminders first). The same hello in two folders on the stand-in build (`drive/standin/cachestand.py`, which keeps a prefix cache by each provider's rule):

| road | first request, in order | second folder: read of input |
|---|---|---|
| OpenAI key, Responses (gpt-5.5) | instructions; MCP, skills, session, environment, prompt | 32,095 of 32,537 |
| DeepSeek, chat completions | system; deferred list, MCP, skills, session, environment, prompt | 5,629 of 6,063 |
| Gemini key, generateContent (gemini-2.5-pro) | system instruction; one user content: deferred list, MCP, skills, session, environment, prompt | 5,562 of 5,985 |

With the prompt first, as before, two sessions with different prompts share nothing after the system text under a prefix rule (not run: the looks used one prompt).

### One kind of crewmate (R4's build, three runs)
The lead passed effort low in 6 of 6 Crewmate calls and each crewmate landed in 4.8 to 5.9 seconds; on main the same prompt carried no effort in 12 of 12 calls and crewmates took 6.7 to 18.5 seconds.

### Faults found on the way
- Through `ANTHROPIC_BASE_URL` ours takes the road for a gateway and sent no `thinking.block_binding`; a tool loaded by ToolSearch then changed the tools list and Opus 5.5 refused the earlier thinking block (400), ending the turn (run crew1-G). Fixed on main by B22 (6a18c0412).
- In every arm of ours, 2 to 5 times in 36 runs, the model writes `cd toolz; ...` in two Bash calls running; the directory is kept between calls, so the second fails and costs a request.
- Ours' lead passes no effort to its crewmates (0 of 12 Crewmate calls in six runs, with and without R4's sentence fix), so they run at high; today's lead passes low (AIR 14, R4's).

## Not measured yet
- The hosted chat window (the numbers above are each harness's headless run).
- The other wire forms (openai-native, text-late, local): B22 on lead-B's side builds those request pairs; my captures are shared with it.
- Memory of the whole process tree (the table has the harness's own process only).
- Harder tasks: these twelve do not separate the harnesses on capability.
- The interactions wire, OpenRouter, Zen and the compat Responses road after the layout: built by the same code path as the three roads in the table, not run.

## 4. On the real wire again (20 Dec, 20:00 to 22:40, Opus 5.5 at effort high, a second key of 31 dollars)

How: the rig of part 3 (`tmp/R2/real/`: `relay.py` holds the key and prices each request from the provider's own `usage`; `real.py ARM TASK NAME`; `stage.py` a pass of the twelve tasks). Ours reaches the relay as api.anthropic.com through the driver's TLS front; OMP through its base URL. Both harnesses ask the same: max_tokens 128000, effort high, adaptive thinking, display summarized (checked request by request). Memory is the harness process's own peak resident size, sampled every 0.25 s. Every run counts; a failed run too. Only passes run side by side compare: OMP moved from 0.0561 to 0.0666 a run between passes tonight.

### Four passes side by side, 20:02 to 20:14
| arm | runs | solved | dollars a run | requests | plain input | written | read | output | wall s (median) | memory MiB (median) |
|---|---|---|---|---|---|---|---|---|---|---|
| ours, main 9635997c9 (Bash mend in) | 48 | 47 | 0.0725 | 5.85 | 13 | 5,804 | 64,718 | 1,527 | 23 | 36 |
| OMP 19.8.6 | 48 | 48 | 0.0598 | 5.08 | 12 | 4,230 | 78,058 | 1,148 | 22 | 341 |

### The deciding pass: before the Bash mend, after it, OMP (20:25 to 20:30)
| arm | runs | solved | dollars a run | requests | plain input | written | read | output | wall s (median) | memory MiB (median) |
|---|---|---|---|---|---|---|---|---|---|---|
| ours, main f78416d0d (before the Bash mend) | 12 | 11 | 0.0672 | 4.92 | 12 | 5,798 | 53,616 | 1,266 | 19 | 37 |
| ours, main 9635997c9 (Bash mend in) | 12 | 12 | 0.0695 | 5.67 | 13 | 5,648 | 61,568 | 1,444 | 24 | 37 |
| OMP 19.8.6 | 12 | 12 | 0.0651 | 4.75 | 12 | 6,109 | 70,038 | 1,027 | 21 | 355 |

### The mend's parts alone (20:31 to 20:38; each new build's first runs wrote its own head)
| arm | runs | solved | dollars a run | requests | plain input | written | read | output | wall s (median) | memory MiB (median) |
|---|---|---|---|---|---|---|---|---|---|---|
| ours, the git sentence alone | 12 | 12 | 0.0719 | 4.75 | 12 | 6,555 | 49,933 | 1,243 | 31 | 37 |
| ours, the session folder alone | 12 | 12 | 0.0744 | 4.83 | 12 | 6,742 | 51,625 | 1,304 | 50 | 36 |
| OMP 19.8.6 | 12 | 12 | 0.0585 | 4.92 | 12 | 4,138 | 75,832 | 1,128 | 31 | 347 |

### After the revert, with Grep's mends and the lean shell results (20:40 to 20:49; ours' heads warmed first, OMP's head had gone cold: its first requests cost 0.0191 against 0.0084 warm)
| arm | runs | solved | dollars a run | requests | plain input | written | read | output | wall s (median) | memory MiB (median) |
|---|---|---|---|---|---|---|---|---|---|---|
| ours, main 9e86ba3a2 (command sentence reverted, Grep mends, lean shell) | 12 | 12 | 0.0633 | 4.83 | 12 | 5,198 | 51,851 | 1,343 | 34 | 38 |
| ours, the same with the command sentence back | 12 | 12 | 0.0677 | 4.83 | 12 | 5,736 | 54,804 | 1,398 | 32 | 38 |
| OMP 19.8.6 | 12 | 12 | 0.0666 | 5.00 | 12 | 6,100 | 74,694 | 1,055 | 47 | 358 |

Read head for head (OMP's first request at its warm 0.0084): ours 0.0633, OMP 0.0558. As run, ours is 5% under OMP; head for head 13% over. What is left back to back is output: 1,343 tokens a run against 1,055 (shell command text 736 characters against 393: 3.33 shell calls against 1.92; thinking 141 against 89). Requests (4.83 against 5.00) and reads (52k against 75k) are ours' way.

### What the tonight's runs found
- The command sentence of the Bash mend (do not read, search or edit through the shell) moved the model to Grep (0 to 1.42 calls a run) and cost requests: Grep answered file names by default and the model asked again for the lines (7 of 19 Greps in one pass). Reverted (f427b1a15). With Grep's lines by default it still cost 7% (w1), because Read and Grep results are bigger than the shell's.
- R4's lean results are on main: a Grep that asks for context lines answers lines; lines by default; the path once a file; a shorter Edit receipt (priced: four marker tasks 0.0580 against main's 0.0684 on the same tasks).
- C1's ChangeSet behind ToolSearch: four marker tasks 0.1052 against main's 0.0975, ChangeSet never fetched: not landed.
- A false refusal, ours and today's alike: Grep with context, a Read of other lines, an Edit of a line Grep showed is refused as "the file changed" (1 run in 36; recipe tmp/R2/grep-read-edit.md, S9's).
- A rig fault, found by C1: runs in a folder under /Users/user read /Users/user/.mercury/MERCURY.md as project instructions (13,240 characters a run). The runs made there (pd1, pace1, pace2) do not count; every table here ran on BIWIN.
- Every run's line: wave3/report/evidence/cost-night/runs-before-final.tsv.

### The last comparison: main 61068d4e2 against OMP, three passes back to back, both heads warmed first (21:21 to 21:26)
| arm | runs | solved | dollars a run | requests | plain input | written | read | output | wall s (median) | memory MiB (median) |
|---|---|---|---|---|---|---|---|---|---|---|
| ours, main 61068d4e2 | 36 | 36 | 0.0574 | 4.78 | 11 | 4,648 | 50,289 | 1,202 | 15 | 37 |
| OMP 19.8.6 | 36 | 36 | 0.0593 | 4.89 | 12 | 4,347 | 75,665 | 1,119 | 15 | 358 |

By pass, dollars a run: ours 0.0552, 0.0595, 0.0574; OMP 0.0605, 0.0565, 0.0609. Ours is 3% under OMP over the 36 runs; the passes overlap. The first request costs the same on both with a warm head (ours 0.0084 to 0.0090, OMP 0.0083 to 0.0085). Ours reads a third less (50k against 76k tokens a run) and writes a little more (4,648 against 4,347); output 1,202 against 1,119. Memory: 37 MiB against 358 (OMP's worker daemons, outside its process group, are not in that number).

### A taste of one sentence pair in the lead's system prompt (C1's branch c1-verify-sentence 9ce407ee8, his words: "After a change, run the test that the user names. Run all the tests only when no smaller test includes the change.")
One run each of three, rename, toolz and cachetools: 0.0753 a run, 4 of 4 solved, 5.00 requests, output 1,473, test runs 2.25 a run. Main's same four tasks in the last comparison (12 runs): 0.0888, 6.33 requests, output 1,829, test runs 2.92. Main's own passes on these four ran 0.0843 to 0.0975. One run a task: a taste, not a price.

### The key
Spent 28.170170 dollars of the 31 (stopped under 29): smoke runs, nine passes and controls, the bisect, three pricings, the last comparison and the taste. Runs that do not count (made in a folder that put /Users/user/.mercury/MERCURY.md into ours' first message, or cut by the stand-by): pd1, pace1, pace2, the first fin1. Every counted run's line: wave3/report/evidence/cost-night/runs-before-final.tsv, runs-final.tsv, runs-taste.tsv; the method: cost-night/method/.
