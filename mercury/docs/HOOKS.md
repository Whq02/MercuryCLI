# Hooks

<!-- answers: how to run your own command when something occurs in Mercury: stop a tool call or ask about it, format a file after an edit, run the tests before the model finishes, add words to each prompt, get a notification when Mercury waits for you, and why a hook does not run -->

A hook is a shell command of your own that Mercury runs at an event, for example before a tool call or after a change. The command reads the facts of the event. It can stop the action, add words for the model, or only do its own work.

To permit or refuse a command without a program, use a rule: [Trust and permissions](TRUST.md#permit-ask-or-refuse-with-a-rule). To keep files from changes, also [use a rule](#keep-files-from-changes) and not a hook.

## Make a hook

You can ask Mercury to write a hook for you. To write one yourself, follow this example. It refuses a `git push` that names `main`.

1. Write the command in the project, in the file `scripts/no-push.sh`:

   ```sh
   #!/bin/sh
   case "$(cat)" in
     *push*main*)
       echo "Do not push to main. Push a branch and open a pull request." >&2
       exit 2 ;;
   esac
   ```

2. On macOS and Linux, permit the file to run: `chmod +x scripts/no-push.sh`.
3. Write the hook in the file `.mercury/settings.json` of the project:

   ```json
   {
     "events": {
       "hooks": {
         "tool.before": [
           { "name": "no push to main", "match": "Bash(git push *)", "run": "./scripts/no-push.sh" }
         ]
       }
     }
   }
   ```

4. Approve the hook in a terminal, in the project folder: `mercury trust --yes`. As an alternative, start `mercury` in the folder and select `Use these settings`.

If the model tries `git push origin main`, the command does not run. The chat shows `hook no push to main blocked tool.before: Do not push to main. Push a branch and open a pull request.` The model reads the same words and continues the turn.

## Select the settings file

| File | Where the hook runs | Approval |
| --- | --- | --- |
| `settings.json` in Mercury's home folder: `~/.quicksilver`, on Windows `%LOCALAPPDATA%\Quicksilver` | In all your projects. | Not necessary. |
| `.mercury/settings.json` in the project | In this project, for each user who has the file. | Each user approves it, and approves each change to it. |
| `.mercury/settings.local.json` in the project | In this project, only for you. | The same. |

The hooks of all these files run. A change applies immediately, also in a chat that you opened before.

If two files have the same command with the same `match`, it runs one time. It then has the longer `timeout`, and `failClosed` in one of the two files is sufficient.

Hooks of the same event run at the same time. If one of them stops the action, the action stops. A hook cannot use the result of a different hook of the same event. To do steps in sequence, write them in one command.

## Examples

These hooks are for the `settings.json` in Mercury's home folder. The first one needs `black` and `jq` on your computer.

```json
{
  "events": {
    "hooks": {
      "tool.after": [
        { "name": "format", "match": "Edit|Write", "run": "black -q \"$(jq -r .input.file_path)\"" }
      ],
      "turn.start": [
        { "name": "branch", "run": "echo \"The git branch is $(git branch --show-current).\"" }
      ],
      "session.state": [
        { "name": "ping", "match": "needs-you", "run": "notify-send 'Mercury waits for you'" }
      ]
    }
  }
}
```

- `format` runs your formatter on each file that a tool of Mercury changes. It does not run when a shell command changes a file.
- `branch` adds a sentence to each prompt. The model reads it, and the chat does not show it.
- `ping` runs when a chat waits for your answer. `notify-send` is a command of Linux. On macOS and Windows, use one of these entries:

```json
{ "name": "ping", "match": "needs-you", "run": "osascript -e 'display notification \"Mercury waits for you\"'" }
```

```json
{ "name": "ping", "match": "needs-you", "shell": "powershell", "run": "[console]::beep(880, 400)" }
```

## Keep files from changes

CAUTION: Do not use a hook with `"match": "Edit|Write"` to keep files from changes. The agent can also write a file with a shell command. Then the hook does not run.

Use a deny rule. It stops `Edit`, `Write`, `ChangeSet` and `NotebookEdit`, and also `echo x > src/a.py` in the shell:

```json
{ "guardrails": { "deny": ["Edit(src/**)"] } }
```

Write it in the `settings.json` in Mercury's home folder. [Trust and permissions](TRUST.md#permit-ask-or-refuse-with-a-rule) tells more about rules.

## Run the tests before the model finishes

A `turn.answer` hook runs when the model wants to finish. With exit code 2, the model reads the words of the hook and continues its work. Write this script in `scripts/test-hook.sh`. On macOS and Linux, permit the file to run.

```sh
#!/bin/sh
case "$(cat)" in *'"again":true'*) exit 0 ;; esac
result=$(make test 2>&1) && exit 0
echo "$result" | tail -n 40 >&2
exit 2
```

Then add the hook to the settings file:

```json
{ "events": { "hooks": { "turn.answer": [ { "name": "tests", "run": "./scripts/test-hook.sh", "timeout": 300 } ] } } }
```

CAUTION: Keep the line with `"again":true`. Without it, a test that always fails keeps the model at work again and again. Each new try uses your quota.

Keep the words of a hook short. The model reads all of them, and a long text uses many tokens. In this example `tail -n 40` keeps the last 40 lines.

## Events

| Event | When Mercury runs the hook | Values of `match` |
| --- | --- | --- |
| `session.start` | When a chat or a run starts. | `new`, `resumed` |
| `turn.start` | When you send a prompt, before the model reads it. | |
| `tool.before` | Before a tool call. | The name of the tool. |
| `tool.after` | After a tool call. | The name of the tool. |
| `permission.ask` | When a tool call waits for your permission. | The name of the tool. |
| `turn.answer` | When the model wants to finish. | |
| `turn.end` | When the turn is complete. | `completed`, `failed`, `interrupted` |
| `crewmate.start`, `crewmate.end` | When a crewmate starts or finishes. | For `crewmate.end`: `finished`, `failed`, `stopped` |
| `session.state` | When a chat needs your answer or has a new result. | `needs-you`, `ready-to-review` |
| `file.changed` | When a file of the entry changes. The entry names its files: `"watch": ["notes.txt"]`. A folder means the files that are directly in it. | |
| `session.end` | When the chat or the run closes, or when the chat goes to [rest](SESSIONS.md#run-two-chats-at-once). | |

`/hooks` lists all events and your hooks. To see the `match` values of an event and the source of each hook, select the event. Then press `↵`.

For a tool event, `match` can have these forms. Without `match`, the hook runs each time.

- `Bash`: all shell commands. A command that `Monitor`, `Service`, `Launch`, `Journey`, `Debug` or `Test` starts is also a shell command. A commit that `Git` makes is a `git commit`.
- `Edit|Write`: each file that a tool of Mercury changes, also with `ChangeSet` or `NotebookEdit`. A shell command is not one of these tools.
- `Bash(git push *)`: each shell command that runs `git push`. Mercury reads it as the same text in a [rule](TRUST.md#permit-ask-or-refuse-with-a-rule). For example, it also finds `cd app && git push`, `git -C app push`, `echo $(git push)` and `bash -c 'git push'`. It does not find a `git push` in a script that the command starts. It also does not find one where a variable holds the word `git` or `push`.
- `Edit(src/**)|Write(src/**)`: the same, for files below `src`.
- `mcp__github`: all tools of the MCP server `github`.

## What the command reads

The command gets one line of JSON on standard input. For example, before a tool call:

```json
{"session_id":"7d44853c-4eec-41b6-80c4-e0ed53198cce","transcript_path":"/home/me/.quicksilver/projects/repo/7d44853c.jsonl","cwd":"/home/me/repo","permission_mode":"flow","event":"tool.before","tool":"Bash","input":{"command":"git push origin main","description":"Push the branch"},"call_id":"toolu_01"}
```

- `jq -r .input.command` prints the shell command, and `jq -r .input.file_path` prints the file of a change.
- When one call changes more than one file, a hook with `Edit|Write` runs one time for each file. `jq -r .input.file_path` then prints that file, and `jq -r .written_by` prints the tool that writes it. If the hook stops one file, Mercury changes no file of that call.
- When a different tool starts the shell command, `jq -r .run_by` prints the name of that tool. If one tool call starts more than one command, the hook runs one time for each command. If the hook stops one command, Mercury starts no command of that call.
- `turn.start` has your text in `prompt`. `turn.answer` has the answer of the model in `answer`.
- `tool.after` also has `output`, `ok` and `wall_ms`.
- An event in a crewmate also has `crewmate_id`.

The command runs in the folder of the chat. It gets the variables of the terminal where you opened the chat. The variable `MERCURY_PROJECT_DIR` holds the folder where you started Mercury.

`run` uses bash. On macOS and Linux, it is the bash that Mercury supplies. On Windows, it is the bash of Git for Windows, or the bash that Mercury installs. For a PowerShell command, add `"shell": "powershell"` to the entry.

## What the command can answer

| The command ends with | Effect |
| --- | --- |
| Exit code 0 and no output | Mercury continues. |
| Exit code 2 | Mercury stops the action. The words on standard error tell the reason. |
| Exit code 0 and text, for `turn.start` or `session.start` | The model reads the text. |
| Exit code 0 and one JSON object | The object tells Mercury what to do. |
| A different exit code | The hook failed. Mercury shows one line and continues. |

What exit code 2 does:

- `tool.before`: the tool call does not run, and the model reads the words.
- `tool.after`: the model reads the words together with the result.
- `turn.start`: the prompt does not go to the model. The chat shows the words.
- `turn.answer`: the model reads the words and continues its work.

The JSON object can have these fields:

| Field | Event | Effect |
| --- | --- | --- |
| `block` | Each of these four events | The same as exit code 2, with these words. |
| `permission` | `tool.before` | With `"ask"`, Mercury asks you first. With `"allow"`, it does not ask. Your deny rules and ask rules still apply. For a shell command, `"allow"` has an effect only if `Bash` or `Monitor` starts it. |
| `permission` | `permission.ask` | With `"allow"`, the tool runs and the question closes. Without `"allow"`, the question stays. |
| `input` | `tool.before`, `permission.ask` | The tool runs with this input. It has no effect on the files of a `ChangeSet`. For a shell command, only `Bash` and `Monitor` do this. A different tool runs its own command. |
| `output` | `tool.after` | The model reads this text and not the result. |
| `context` | Each of these four events | The model reads these words. For `turn.answer`, it reads them with your next prompt. |
| `notice` | Each of these four events, `permission.ask` | You read these words, the model does not. |
| `stop` | Each of these four events | The turn ends. A tool call that waits does not run. |

For example, `echo '{"permission":"ask"}'` asks you before each call that the hook matches. In `mercury run`, where no user can answer, Mercury refuses the tool call. In Sovereign mode, `ask` has no effect. To refuse a tool call in all modes, use exit code 2.

A `permission.ask` hook can answer in your place, for example in `mercury run`. It cannot refuse a tool call and it cannot add a question.

In bash, `echo "a\nb"` prints the two characters `\n`. To print a new line, use `printf 'a\nb\n'`.

## Set variables for the shell

A `session.start` hook can set variables for all shell commands of the chat. Write them into the file that `MERCURY_ENV_FILE` names:

```json
{ "run": "echo NODE_ENV=test >> \"$MERCURY_ENV_FILE\"" }
```

## Let a model decide

An entry can have `question` and not `run`. A model reads your question and the facts of the event. Its answer can stop the action, with a reason:

```json
{ "match": "Bash", "question": "Does this command change a database? If it does, block it." }
```

Each question goes to your provider and uses your quota. After 30 seconds without an answer, the action continues.

## A hook takes too long or fails

While a hook runs, the chat shows `waiting on hook slow check   3 s of 600`. To stop it and the turn, press `esc`. The tool call that waits for the hook does not run.

A chat closes at once and does not wait for a `session.end` hook. The hook continues in the background, with the same time limit. A run waits for the hook.

After 10 minutes Mercury stops the command and continues. `"timeout": 30` in the entry sets 30 seconds. The chat then shows `hook slow check (tool.before) timed out after 30s and was killed; the tool.before it guarded proceeded`.

A hook that fails does not stop the action. To stop the action also after a failure or a time limit, add `"failClosed": true`.

If Mercury must not wait, add `"background": true`. The answer of this hook cannot stop an action. With `"wake": true`, the hook also runs in the background, and its exit code 2 starts a new turn with its words. `mercury run` does not wait for a background hook at its end.

## Switch hooks off

- One hook: remove its entry from the settings file.
- All hooks: write `"events": { "disabled": true }` in your own settings file. The entries can stay beside it: `"events": { "disabled": true, "hooks": { … } }`.
- All hooks in one project: write the same line in `.mercury/settings.local.json` of the project.
- Only the hooks of a project: write the same line in `.mercury/settings.json` of the project. Your own hooks continue to run.

## A hook does not run

Open `/hooks` first. If the hook is not there, Mercury did not load it.

| Message | What to do |
| --- | --- |
| `Project settings changed` | Read the change. Then select `Use these settings`, or run `mercury trust --yes`. |
| `mercury health` says `hooks of repo not used … the folder is not trusted` | Start `mercury` in the folder one time and answer `Trust this folder?`. |
| `befor: Invalid key in record` | Correct the name of the event. |
| `Unrecognized key: "colour"` | Remove or correct the field. |
| `hook settings at … tool.before[1]: … — skipped` | Mercury does not use this entry. Correct the entry as the message tells you. |
| `The settings file contains malformed JSON (or is empty)` | Repair the JSON. Mercury does not read the file until then. |
| `failed with exit 127: … ./nothere.sh: No such file or directory` | Correct the path. The command starts in the folder of the chat. |
| No message | Compare `match` with the tool names in `/hooks`. Large and small letters are different: `bash` does not match `Bash`. |
