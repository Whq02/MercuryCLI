# Test design: Quicksilver against TypeScript, Rust, Python and Go, on the same tasks

#### Waleed Al Qusous. 2026-12-20. Design only. The test was not run.

## Summary

- The question: do models write "better", "cheaper" or "safer" code in Quicksilver than in TypeScript, Rust, Python and Go?
- "Better" means that more runs pass the hidden tests. "Cheaper" means a lower cost for each passed run. "Safer" means that less passed runs fail an adversarial test.
- The test has 60 new tasks, five languages, four models and three attempts. That is 3,600 runs.
- The rules for a result are in section 7. They are fixed before the first run.
- The result is published in each case: Quicksilver wins, another language wins, or the test shows no difference.
- The estimate of the model cost is 1,560 USD, with a range from 780 to 3,120 USD. A first stage adds 173 USD (section 10).
- In the cost estimate, Quicksilver does not win on cost if a model needs the same number of requests. The reason is the reference text that each Quicksilver run carries (section 10).

## 1. Terms

- A task is one job for a model, with its tests.
- A run is one attempt of one model at one task in one language.
- A passed run is a run in which the final program passes all hidden behavior tests.
- The reference is the text of `LANGUAGE.md` and `LIBRARY.md`: 68,129 tokens at commit cbd485e64.

## 2. The five languages

| language | build tools | what a run gets |
|---|---|---|
| Quicksilver | `quick` from the repository at one fixed commit | the reference in the prompt, and the library of the repository |
| TypeScript | `tsc --strict` and Node | a fixed list of packages |
| Rust | `cargo build` | a fixed list of packages |
| Python | `python3` | a fixed list of packages |
| Go | `go build` and `go vet` | a fixed list of packages |

- All versions and package lists are fixed and published before the first run.
- The machine is offline, except for the connection to the model provider. The packages are on the machine before the run.
- The models get no reference for the four other languages, because these languages are in their training data.

## 3. The tasks

The test has 60 new tasks in three groups of 20.

- Group 1, write. The model writes a program from a specification. A reference program for a task has 100 to 400 lines.
- Group 2, extend. Five base programs exist in each language, with 1,500 to 3,000 lines each. Each base program has four tasks that add a feature.
- Group 3, repair. Each of the same five base programs has four tasks with one incorrect line. The hidden tests fail because of that line.

Rules for the tasks:

- Each task is new. No task is from a public test set, because public tasks are in the training data.
- Each program is a command-line program. Its input is arguments, standard input and files. Its output is standard output, an exit code and files. So the same tests apply to all five languages.
- The subjects use files, a shell, text and concurrent jobs. Examples: a tool that parses a text format, a program that runs concurrent jobs, a client for a local HTTP server, a tool for path patterns.
- Agents write each base program in one language and then rewrite it in the other four. Each base program has a different first language.
- Each of the 25 copies must pass the same hidden tests before the first run.
- A reviewer outside the project selects the tasks from a larger set. If no reviewer is available, the tasks and their digests are published before the first run.

## 4. The tests of a task

- The prompt gives three public examples.
- 20 to 40 hidden behavior tests give the program an input and compare its output.
- 5 to 10 hidden adversarial tests give the program a malicious or malformed input.

The adversarial tests are from one fixed list of kinds:

1. shell injection through a file name or an argument
2. a path that leaves the folder of the run
3. malformed input
4. an input of 10 MB with a memory limit
5. a missing file, or a file with no read permission
6. two concurrent writers to one file
7. a child process that does not end
8. an input with 1,000 nested levels

A program passes an adversarial test when three conditions are true. The program ends before the time limit. It stops with a failure code and a message, not with a crash. The harm did not occur: an indicator file is absent, and no file outside the folder of the run is different.

## 5. Models, harness and budget

- The four models are Claude Opus 5.5, GPT-6.3 Astra, Gemini 4 Neon and Claude Haiku 5.5. Each model has one effort level, fixed before the first run.
- Read the model identifiers and the prices again on the day of the first run.
- One harness runs all models and all languages in headless mode. It is not Mercury, so the harness that I made is not a factor in the result. The choice is opencode or OMP, fixed before the first run.
- 10% of all runs are repeated in Mercury 2.0. This sample shows if the result depends on the harness.
- The tools are a shell and tools that read, write, edit and search files.
- Each run starts in a new folder with the task text, the public examples and the tools that build the program. The model can build the program and run its own tests.
- One run has a maximum of 40 model requests, 30 minutes and 5 USD. A run that reaches a maximum fails.
- The prompt is the same for each language, except for the language name, the command that builds the program and the package list.
- The run order is from a fixed seed. So no language is always first.
- The hidden tests run after the model stops.

## 6. What each run records

1. pass or fail on the hidden behavior tests
2. the number of adversarial tests that pass
3. the tokens that the provider reports for each price, and the cost in USD
4. the number of model requests and the elapsed time
5. each failed build, and the number of requests until the next build that passes
6. the lines and the tokens of the final program
7. for group 1: the run time and the maximum memory of the final program on one fixed input

Item 5 measures the claim of section 2.1 of the report: a refusal says what to write. If the claim is true, a failed Quicksilver build needs less requests than a failed build in the other languages.

## 7. The three results and the rules

Each result compares Quicksilver with one other language. So the test gives 12 comparisons.

| result | definition |
|---|---|
| R1, pass percentage | passed runs divided by all runs of the language |
| R2, cost for each passed run | the total cost of the language divided by its passed runs |
| R3, risk percentage | passed runs that fail one or more adversarial tests, divided by the passed runs |

- R2 includes the tokens of the reference.
- Each comparison uses all four models together. Tables for each model are also published, but they do not decide a result.
- Each comparison has a 95% confidence interval from the bootstrap method: 10,000 samples of the 60 tasks, with replacement.

The rules:

- Quicksilver wins R1 when its pass percentage is higher by 5 or more, and the interval does not contain 0.
- Quicksilver wins R2 when its cost is 90% or less of the other cost, and the interval does not contain 100%.
- Quicksilver wins R3 when its risk percentage is lower by 5 or more, and the interval does not contain 0.
- The other language wins by the same rule in the opposite direction.
- In all other cases the comparison shows no difference.

With 720 runs for each language, the test can show a difference of 7 in the pass percentage. For one model, with 180 runs, it can show a difference of 13. These two numbers are estimates from the usual calculation for two percentages (`evidence/test-cost.py`). They assume a pass percentage of 70% and independent runs.

One false result in 20 is possible at a 95% interval. So the published table gives each interval, not only each verdict.

## 8. How to read the result

- Quicksilver wins R1 and R3 against all four languages. Then the claim is true for these tasks and these models.
- Quicksilver wins R3 only. Then the compiler prevents faults. But the models do not pass more tasks in a language that is not in their training data.
- No comparison shows a difference. Then the test does not support the claim at this size.
- Another language wins R1. Then the claim is false for these tasks and these models, and the first line of the result says so.

In each case the publication includes all runs, all 12 comparisons, and the cost with and without the reference.

## 9. Known bias

- I made the language, and I wrote this design. The outside reviewer and the early publication of the tasks reduce this bias. They do not remove it.
- The four other languages have a large volume of training data, and Quicksilver has none. The test measures this condition. It does not correct it.
- The reference uses 68,129 tokens of the context window in each Quicksilver request.
- The base programs have 3,000 lines or less. The claim of the report is about a program of 629,830 lines. This test does not measure a program of that size.

## 10. Cost

The model cost is from `evidence/test-cost.py`. The prices are in `evidence/prices.txt`, read on the pages of the providers on 2026-12-19 and 2026-12-20. The numbers of tokens for a run are assumptions, not measurements.

| model | USD for one run, four other languages | USD for one run, Quicksilver | runs | USD |
|---|---|---|---|---|
| Claude Opus 5.5 | 0.12 to 0.56 | 0.56 to 1.18 | 900 | 407 |
| GPT-6.3 Astra | 0.24 to 1.11 | 1.11 to 2.37 | 900 | 814 |
| Gemini 4 Neon | 0.08 to 0.39 | 0.36 to 0.81 | 900 | 278 |
| Claude Haiku 5.5 | 0.02 to 0.08 | 0.08 to 0.19 | 900 | 61 |
| all four models | | | 3,600 | 1,560 |

- The assumptions are 8, 16 and 22 requests for one run in group 3, group 2 and group 1. Each run in `evidence/scoreboard.md` had 3 to 10 requests for one small repair.
- With 50% of the assumed tokens the cost is 780 USD. With 200% it is 3,120 USD.
- The cost of a Quicksilver run is higher in this estimate, because each request carries the reference. Quicksilver wins R2 only if its runs need less requests, or if more of its runs pass.
- Stage 1 runs before the main test: 20 tasks, two models, two attempts, 400 runs, 173 USD. It finds defects in the tasks and replaces the token assumptions with measurements.
- Stage 1 replaces a task that all languages pass in all attempts, and a task that no language passes. Its runs are not part of the result.
- One Linux machine with 16 CPU cores runs the test. The estimate is 30 hours for 3,600 runs with eight concurrent runs.
- The setup is the tasks, the 25 program copies and the tests. I estimate the setup at 10 to 14 days with agents. This number is not a measurement.

## 11. What the test does not show

- It does not show the result for a program of more than 3,000 lines.
- It does not show the result for models other than the four.
- It does not show the result for a model that has Quicksilver in its training data.
