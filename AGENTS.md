- Quicksilver is a language for agents. It has its own compiler and runtime.
- The compiler identifies unsafe code. It tells the agent what to write instead.
- A repeated error needs a change in the language, not a workaround.
- The runtime manages memory without a memory collector or a memory scan.
- Code has no comments.

- An agent signals only a process it started. It never targets `PID -1` or all processes of a user.
- A signal test targets one temporary process that the test started.
- A commit message is one sentence in controlled English. It says what a user gets. It has at most one number.
- Mercury does not use Bun to build or run. The tools use fixed versions of Python and Node.
