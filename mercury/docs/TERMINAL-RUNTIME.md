# The shell that runs commands

<!-- answers: which shell runs the commands of the agent on macOS, Linux and Windows, does it read my .bashrc or .zshrc, why a variable or a cd is gone in the next command, how long a command can run, where a long output goes, and what runs in the background. -->

The agent runs commands with a tool that has the name `Bash`. On Windows it also has a tool for PowerShell. This page tells what a command gets and what it leaves.

## Which shell it is

- **macOS and Linux:** Mercury has its own `bash` 5.3 and uses it for each command. If that shell does not start, Mercury uses the `bash` of your system. It does not use `zsh` or `fish` for commands.
- **Windows:** if you have a `bash` 5, for example from Git for Windows, Mercury uses it. If not, it uses its own `bash`. To select one, set the environment variable `MERCURY_GIT_BASH_PATH` to the path of `bash.exe`.

`mercury health` shows the shell in the row `Bash tool shell`.

A command that you run yourself with `!` uses the same shell.

## What a command gets from your profile

At the start of a chat, Mercury reads your profile files one time. Each command then gets your aliases, functions, options and variables from `~/.bash_profile` and `~/.bashrc`.

On Ubuntu, Debian and WSL, the first lines of `~/.bashrc` stop it for a shell that is not interactive. Your lines below them do not apply to the agent. Put an alias or a variable for the agent before the first line of `~/.bashrc`.

If the shell of your account is `zsh`, a command gets the variables that `~/.zshenv`, `~/.zprofile` and `~/.zshrc` export, for example `PATH`. It also gets your aliases, but not the functions of `zsh`.

If a program is in your terminal but the agent says `command not found`, its folder is not in the `PATH` that these files export. Add the folder there. Then start a new chat.

## What stays between two commands

Each command starts in the folder of the chat, in a new shell. A `cd`, a variable or an `alias` of one command does not stay for the next command. If you want to use a virtual environment of Python, tell the agent the path of its `python`.

Files stay, and also the programs that a command started in the background.

## How long a command can run

A command can run for two minutes. Then it continues in the background, and the agent goes on. Only a command that starts with `sleep` stops at that time. When it ends, the agent gets the result, and the chat shows a row `[Background]`.

- `/runs` shows the commands in the background. To stop one, select it and press `x`.
- While a command runs, `shift+b` puts it in the background immediately.
- `MERCURY_SHELL_TIMEOUT_MS` changes the two minutes, in milliseconds. Set it before you start Mercury.

## Where a long output goes

The agent reads a maximum of 30,000 characters of an output. For a longer output, Mercury saves the full text in a file. The agent gets the first and the last part and the path of the file.

You see a short row, for example `Ran 1 bash command ▸`. Press `ctrl+o` to read the output.

## A command waits for an answer

A command of the agent has no keyboard. If a program asks a question, for example for a password, it gets no answer and fails or waits. Run that program yourself in a different terminal. If the program has an option for the answer, for example `--yes`, tell the agent to use it.

In each permission mode, Mercury refuses commands that can delete a disk or change your system. [Trust and permissions](TRUST.md#a-command-was-refused-by-a-ward) lists them.
