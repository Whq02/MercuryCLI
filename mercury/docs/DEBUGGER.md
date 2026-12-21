# Debug a program and run tests

<!-- answers: can Mercury use a debugger, set breakpoints and look at variables in Python, JavaScript, Go, C, C++, Rust, C# or PHP, what must be installed, and how it runs and repeats failed tests. -->

Mercury has a debugger. The agent can stop a program at a line, read its variables, run it one line at a time and evaluate an expression. This finds errors that you cannot see in the text of the program.

## Ask for it

Write what is incorrect, and how to start the program. For example:

- `The total in invoice.py is wrong for the second customer. Use the debugger to find the line.`
- `Debug the failed test in cart.test.ts. Stop where the price changes.`

In Default mode, Mercury asks before it starts the program. The program can do what you can do on your computer.

## Which languages

| Language | What you need |
| --- | --- |
| Python | nothing |
| JavaScript and TypeScript | nothing |
| C, C++ and Rust | a compiler that writes debug information, for example `gcc -g` or `cargo build` |
| Go (`.go`) | the `go` command |
| C#, F# | the .NET SDK |
| PHP | PHP with Xdebug |
| Ruby, Dart, Kotlin, Elixir | the debugger of that language on your `PATH` |

If a debugger is missing, the agent tells you what to install.

To add a debugger of your own, write it in `dap-adapters.json` in Mercury's home folder.

## Run tests

Ask `Run the tests of the parser`. The agent finds the test program of your project, for example `pytest`, `vitest`, `go test` or `cargo test`. It can run one test, all tests, or only the tests that failed before. The result names each failed test with its file and line.

If your project has its own command for tests, write it in `MERCURY.md`. Then the agent always uses it.

## Launch profiles

If your project has `.vscode/launch.json`, the agent can use its configurations: `Start the profile "API server" with the debugger`.
