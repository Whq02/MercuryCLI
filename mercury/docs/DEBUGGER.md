# Debug a program and run tests

<!-- answers: can Mercury use a debugger, set breakpoints and look at variables in Python, JavaScript, Go, C, C++, Rust, C#, PHP, Ruby, Dart, Kotlin or Elixir, what must be installed, what a debugger cannot do, and how it runs and repeats failed tests. -->

Mercury has a debugger. The agent can stop a program at a line, read its variables, run it one line at a time and compute an expression. This finds errors that you cannot see in the text of the program.

The debugger also stops a program at an error that the program does not handle. Then the agent can read the variables at that line. This applies to Python, JavaScript, TypeScript, C, C++, Rust, Go, C#, F# and Dart.

## Ask for it

Write what is incorrect, and how to start the program. For example:

- `The total in invoice.py is wrong for the second customer. Use the debugger to find the line.`
- `Debug the failed test in cart.test.ts. Stop where the price changes.`

In Default mode, Mercury asks before it starts the program. The program can do what you can do on your computer.

While a program is in the debugger, the chat does not rest. The row of the chat in the Session Manager tells you why. Tell the agent to stop the debugger when you do not need the program.

## Which languages

| Language | What you need |
| --- | --- |
| Python | nothing |
| JavaScript and TypeScript | nothing |
| C, C++ and Rust | a compiler that writes debug information, for example `gcc -g` or `cargo build` |
| Go (`.go`) | the `go` command |
| C#, F# | the .NET SDK |
| PHP | PHP with Xdebug |
| Ruby (`.rb`) | the debugger of Ruby: `gem install debug` |
| Dart (`.dart`) | the Dart SDK |
| Kotlin (`.kt`) | `kotlin-debug-adapter` on your `PATH`, and a Gradle project |
| Elixir (`.exs`) | ElixirLS on your `PATH`, and a Mix project |

If a debugger is missing, the agent tells you what to install.

A Python program runs with the virtual environment of its project, for example the folder `.venv`. If the debugger cannot use that Python, it uses a different one and the agent tells you.

To add a debugger of your own, write it in `dap-adapters.json` in Mercury's home folder.

## What a debugger cannot do

- PHP: The agent can stop a program that runs only with Xdebug 3.3 or later, on Linux and Windows.
- PHP, Ruby and Kotlin: The debugger stops at an error only when the agent tells it to do so. In PHP and Ruby, it then stops at each error, also at an error that the program handles.
- Kotlin: The debugger starts the file that has `main`. It can fail to stop at a line that runs immediately after the program starts. It reads the value of a name, but it cannot compute an expression.
- Elixir: The debugger starts an `.exs` script with `mix run`. It stops the program only at a line in a module of the project. It does not stop at an error. It does not show the line of a program that does not end.
- Dart, Kotlin and Elixir: The debugger cannot stop a program before its first line. The agent stops the program at a line that it selects.

## Run tests

Ask `Run the tests of the parser`. The agent finds the test program of your project, for example `pytest`, `vitest`, `go test` or `cargo test`. It can run one test, all tests, or only the tests that failed before. The result names each failed test with its file and line.

If your project has its own command for tests, write it in `MERCURY.md`. Then the agent always uses it.

## Launch profiles

If your project has `.vscode/launch.json`, the agent can use its configurations: `Start the profile "API server" with the debugger`.
