# Code cells and code mode

<!-- answers: what the Eval rows in the chat are, how Mercury runs Python or JavaScript for a calculation or a plot, which Python it uses and how to add a package, what /codemode does and when to use it. -->

For calculations, data and work with many small steps, the agent writes short programs in Python or JavaScript and runs them. In the chat, this is a row with the name `Eval`. You do not start it yourself. You can ask for it: `Use Python to count the errors for each day in app.log`.

A program can do what you can do on your computer, as a shell command can. The permission mode and your rules apply. In Default mode, the card shows the full program before it runs.

## What stays between two programs

The programs of one chat share their variables. The agent can read a large file one time and then ask many questions about it. After 15 minutes without a program, or when the chat ends, the variables are gone. The files that a program wrote stay.

## Python and JavaScript

- **JavaScript** needs nothing. Node is in the installation of Mercury.
- **Python** needs nothing. Mercury uses the virtual environment that is active in your terminal. If none is active, it uses the folder `.venv` of your project, then the `python3` of your computer. If your computer has no Python, or a version before 3.10, Mercury uses its own. If a package is missing, tell the agent to install it.

`mercury health` shows both in the row `Eval languages`.

## Code mode

In code mode, the model writes one program that calls many tools, not one call after the other. For work with many files, this uses less context and less time.

- `/codemode` turns it on for this chat. `/codemode` again turns it off.
- `mercury run --code-mode "..."` starts a run in code mode.
- Code mode needs the permission mode Flow or Sovereign.

The permission mode and your rules also apply to each tool in a program. If a rule refuses one, the program gets the refusal.
