# Trust and permissions

<!-- answers: when Mercury asks before it acts and how to change that (Flow, Default, Sovereign, shift+tab), can it delete files or read my API keys, how to allow or deny a command with a rule, why a ward refused a command, and what `Trust this folder?` and `Project settings changed` mean -->

Four controls decide what the agent can do on your computer:

- **The permission mode** decides when Mercury asks you.
- **Your rules** permit, ask about or refuse single commands and files.
- **Wards** refuse commands that can delete a full disk or change your system. They apply in Flow and in Default mode.
- **Trust** decides whether the settings of a project can run commands.

## Select when Mercury asks

Press `shift+tab` in the chat. Each press goes to the next mode: Flow, Sovereign, Default. The line above the composer shows the mode. In Default mode there is no line.

| Mode | What it does | Use it for |
| --- | --- | --- |
| `flow` | It edits the files of your project and runs commands without a question. It asks before the actions in [the next list](#what-flow-asks-before). | Usual work. A new chat starts in Flow. |
| `default` | It asks before each edit and before each command that changes something. Commands that only read, for example `ls` and `git status`, run without a question. | A project where you want to see each change first. |
| `sovereign` | It asks nothing. | A container or a virtual machine that you can replace. |

To set the mode for new chats, open `/config`, type `permission` and press `↵` to select the row `Default permission mode`. Press `→` until the row shows the mode. Then press `↵` to save. For one start, use `mercury --mode default`, `--mode flow` or `--mode sovereign`.

Each chat keeps its own mode. When you open a chat again, it has the mode that you set there, and a branch of it has the same mode. If Mercury cannot read that mode, it opens the chat in Default and tells you.

The first start with `--mode sovereign` shows a warning. Select `Yes, I accept` to continue. `No, exit` closes Mercury.

CAUTION: Before you use Sovereign, copy your work. In that mode the agent can change or delete each file that you can change.

Your deny rules apply in all modes, also in Sovereign. Wards and [the protection of key files](#files-that-mercury-protects) do not apply in Sovereign.

## What Flow asks before

- `git push`, and git commands that remove work or change history: `git reset --hard`, `git clean -f`, `git branch -D`, `git filter-branch`.
- An action that merges or releases on GitHub or GitLab, for example `gh pr merge`.
- A command that publishes a package or an image, for example `npm publish` or `docker push`.
- A command that changes a live system, for example `vercel --prod`, `terraform apply` or `kubectl apply`.
- A change or a deletion outside the project and the temporary folders.
- A change to an instruction file, for example `MERCURY.md`.
- A command that has an ask rule.

The card says why it asks: `Flow asks before git push: it publishes history.`

CAUTION: Before a large task, commit your work with git. Flow does not ask before it changes or deletes a file of your project. `/rewind` puts back [the changes of the agent](CHAT.md#undo-what-the-agent-did), but not a file that a shell command deleted outside a git repository.

## Answer a permission card

The card shows the command or the change. To answer, press the number of a row. You can also select a row with `↑` and `↓`. Then press `↵`.

| Row | What it does |
| --- | --- |
| `Yes` | It permits this one action. |
| `Yes, and don't ask again for ...` | It permits the action and saves a rule for this project. The row shows the command that the rule permits. |
| `Yes, allow all edits in ... for this session` | It permits all edits in that folder for the rest of this chat, also when you open the chat again. To stop it, remove the rule in `/permissions`. |
| `Yes, switch to Flow (shift+tab)` | It permits the change to the file, and the mode becomes Flow. |
| `No, and tell Mercury what to do differently (esc)` | It refuses the action. The agent reads your answer and continues. |

To add words to your answer, press `tab` on the row and type. `ctrl+e` asks for an explanation of the command. On the row `don't ask again`, you can edit the words of the rule before you press `↵`.

If the card has no `don't ask again` row, add a rule yourself.

## Permit, ask or refuse with a rule

`/permissions` shows your rules in three tabs: `Allow`, `Ask` and `Deny`. To add one:

1. Open `/permissions`.
2. Select the tab with `←` and `→`.
3. Press `↓` to select `Add a new rule…`. Then press `↵`.
4. Write the rule. Then press `↵`.
5. Select where to save it: this project only for you, this project for all, or all your projects.

To remove a rule, select it in the same list and press `↵`.

You can also write rules in a settings file:

```json
{
  "guardrails": {
    "allow": ["Bash(npm test)", "Bash(git commit *)", "Edit(docs/**)"],
    "ask": ["Bash(docker *)"],
    "deny": ["Read(secrets/**)", "Bash(rm *)"]
  }
}
```

[Settings](SETTINGS.md) tells where these files are.

| Rule | What it applies to |
| --- | --- |
| `Bash(npm test)` | exactly this command |
| `Bash(npm *)` | each command that starts with `npm` |
| `Bash` | all shell commands |
| `Edit(src/**)` | edits and new files below `src` |
| `Read(.env)` | reads of this file, also with `cat` in the shell |
| `WebFetch(domain:example.com)` | web pages of this host |
| `mcp__github` | all tools of the MCP server `github` |

- A deny rule wins over an ask rule, and an ask rule wins over an allow rule.
- In a command with `&&`, `;` or a pipe, Mercury examines each part. If one part has no rule, it asks.
- The rules for `Bash` also apply to each command that `Monitor`, `Service`, `Launch`, `Journey`, `Debug` or `Test` starts. A commit that `Git` makes is a `git commit`.
- In Default mode, a command that makes or changes a file also needs an `Edit` rule for that file.
- On Windows, a rule for PowerShell commands starts with `PowerShell`, for example `PowerShell(npm *)`.
- A new rule applies immediately. For the actions in [the list of Flow](#what-flow-asks-before), it applies from the next chat. The row `don't ask again` of a card applies immediately for these also.

To tell the agent why a rule refuses, add your words in `guardrails.reasons`:

```json
{ "guardrails": { "deny": ["Bash(ls *)"], "reasons": { "Bash(ls *)": "List files with Glob here." } } }
```

## A command was refused by a ward

The message is `Ward '...' blocked this Bash call`. In Flow and in Default mode, wards refuse a command before Mercury asks you. They refuse:

- `sudo`, `doas` and `pkexec`
- a command that deletes the full disk, a system folder, your home folder or the home folder of a different user
- a command that formats a disk, writes to a device or stops the computer
- a script from the network that goes directly into a shell
- a command that continues after the session, or that starts with the computer
- a change of the git configuration for all your repositories, or a change to the hooks of git
- a forced push to `main` or `master`

To run one of these commands, use Sovereign mode, or run it yourself in a different terminal. The agent can give you the exact line.

To change the wards for all chats, open `/config` and type `wards`. With `warn`, Mercury writes a warning and runs the command. With `off`, there are no wards.

You can add wards for a project in `.mercury/wards.json`. They only add to the wards of Mercury, and `warn` does not change them. They apply in all modes, also in Sovereign:

```json
[{ "name": "no-foo", "teach": "Do not run foo here. Run bar.", "scope": "bash", "patterns": ["\\bfoo\\b"] }]
```

## Files that Mercury protects

These apply in Flow and in Default mode:

- Mercury refuses a command that names the folder with your Mercury sign-ins and API keys. The refusal says `holds Mercury's own credentials`. A code cell cannot open the files in that folder. But a program that finds the folder itself can read your keys. In `default`, Mercury asks you first. In `flow`, it does not ask.
- The agent cannot write to the usual places of keys and passwords, for example `~/.ssh`, `~/.aws` or `~/.npmrc`. An `Edit` rule with the exact path in your own settings permits it.
- `WebFetch` and the browser cannot open the metadata address of a cloud machine.

In Sovereign mode, Mercury refuses none of these, with one exception. The `Read`, `Write` and `Edit` tools cannot open a file in the folder with your Mercury sign-ins and API keys, but a command can.

This protection finds the usual forms of a command. It is not a sandbox: a program that the agent starts can do what you can do. For full isolation, run Mercury in a container or a virtual machine.

## Trust this folder?

Mercury asks `Trust this folder?` the first time you start it in a folder. A project can contain settings that run commands: hooks and MCP servers. Mercury does not use them before you answer. But the deny rules and the ask rules of a project always apply. The agent always reads the instruction files of a folder in which it works, for example `MERCURY.md`.

- **`Yes, I trust this folder`:** Mercury uses the settings of the project. In a git repository, the answer applies to the full repository and its worktrees.
- **`No, exit`:** Mercury closes and runs nothing.

Your answer also applies to each folder in the trusted folder, for example to a project that you get later with `git clone`. Do not trust a folder in which you put downloads.

Your yes does not let a project decide where Mercury sends your prompts and your keys. See [What a project cannot set](SETTINGS.md#what-a-project-cannot-set).

Do not trust a folder from an unknown source. First read its `.mercury` folder and its `MERCURY.md`.

If you trust your home folder, that answer applies only to the home folder and not to the folders in it.

To remove the trust, open `.mercury.json` in Mercury's home folder. Below `projects`, at the path of the folder, set `hasTrustDialogAccepted` to `false`. Mercury asks again at the next start. If you also trust a folder above it, add `"hasTrustDialogRefused": true` at the same path.

## Project settings changed

After you trust a folder, Mercury records the content of its settings files. A new version can change what they run, permit or send, for example after `git pull`. Mercury then shows each change and asks:

- **`Use these settings`** approves the changes.
- **`Keep the approved settings`** continues with the settings that you approved before.

In a run without a screen, Mercury uses the approved settings and says `Project settings changed ... approve in a terminal: mercury trust`. `mercury trust` shows the changes and asks. `mercury trust --yes` approves them without a question.

A change that you make through Mercury, for example in `/config` or `/permissions`, needs no approval. A change that you make in an editor does.

## Allow external instruction file imports?

Mercury shows this question when the `MERCURY.md` of a project imports a file from outside the project. The card shows the path of each file. If you did not write this project, answer `No, disable external imports`.

## A warning about hidden characters

`MERCURY.md carries 1 hidden character` means that a file for the model contains a character that you cannot see, for example a space of zero width. A character that you cannot see can hide an instruction. Mercury uses the file as it is. `/health` shows the file, the line and the column. If you did not put the character there, remove it.

## When no person can answer

- **`mercury run`:** Mercury refuses each action that needs an answer, and the run continues. The outcome says which tool was not approved. Permit the tools that you need with `--allowed-tools "Bash(npm test)"`, or select a different mode with `--mode`. `--mode dontAsk` runs only what your rules permit.
- **A folder without trust:** `mercury run` works there and reads the instruction files of the project. It works without the hooks, skills, MCP servers and settings of the project, and `mercury health` names them. Its deny and ask rules still apply. For its own work, Mercury starts no program of that folder, for example `ruff` in `.venv`. It uses your programs.
- **A crewmate:** its question opens in your chat. The crewmate waits until you select an answer.
- **A phone:** if you connected your phone, it shows the questions of the chat. See [Phone](PHONE.md).
