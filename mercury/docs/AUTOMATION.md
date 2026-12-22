# Mercury in a script, in CI, from a program or in an editor

<!-- answers: how to use Mercury in a script without the screen (mercury run, headless), get JSON or set fields, what the exit codes mean, a time or money limit, why nobody could answer, CI, Docker, and how a program or an editor drives a chat. -->

`mercury run` answers one prompt without the screen, and then it ends. `mercury runner` lets a different program operate a full chat. `mercury acp` does that for a code editor. All three use the sign-ins, the settings and the models of the chat.

## Run one prompt from a script

```sh
mercury run "List the TODO comments in src"
```

The answer goes to standard output. Warnings and errors go to standard error. The run works in the current folder and has the tools of a chat.

| What you want | What to write |
| --- | --- |
| A prompt from a file | `mercury run - < prompt.txt` |
| A prompt about the output of a command | `git diff \| mercury run "Review this change"` |
| A model and an effort | `mercury run "..." --model claude-haiku-5-5 --effort low` |
| A different folder | `mercury --project /path/to/repo run "..."` |
| A git worktree of its own | `mercury run "..." -w nightly` |

With `-w nightly`, the run works in `.mercury/worktrees/nightly` on the branch `worktree-nightly`. The worktree stays after the run.

Write the prompt before an option that takes a list, for example `--allowed-tools`. If not, the option takes the prompt as a list item, and Mercury says `No prompt reached run`.

If the run starts crewmates, it waits for them. A shell command in the background stops when the run ends.

## Get JSON from a run

`--format json` prints one JSON object on one line. This is the output of one run. It has line breaks added, and it does not show each field:

```json
{"type":"outcome","schema":1,"turn":1,"status":"completed",
 "answer":"There is one TODO comment: `src/sum.ts` line 2, `refuse NaN`.",
 "steps":2,"wall_ms":400,"cost_usd":0.000282,
 "usage":{"input_tokens":2400,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":84},
 "denials":[],"session_id":"7138f48a-9750-43db-a824-88fa223b2b6e"}
```

| Field | What it holds |
| --- | --- |
| `status` | `completed`, or the reason why the run is not complete. See [the exit codes](#what-the-exit-codes-mean). |
| `answer` | Last text of the model. Without `--format`, the run prints only this. |
| `error` | `message` is a sentence and `class` is one word for your program. |
| `denials` | Each refused tool call: `tool`, `call_id`, `input`. |
| `notices` | Warnings. If there are none, the field is absent. |
| `steps`, `wall_ms` | The number of model replies, and the time in milliseconds. |
| `usage`, `cost_usd` | The tokens and the cost in US dollars. A Claude subscription has no cost here. |
| `session_id` | Use this id with `--resume`. |

### Get set fields, not text

`--schema` takes a JSON Schema object, not the name of a file. For a schema in a file, use `--schema "$(cat schema.json)"`. Without `--format`, the run then prints only the value. With `--format json`, the value is in the field `structured`.

```sh
mercury run "Which files have TODO comments?" --format json --schema '{"type":"object","properties":{"files":{"type":"array","items":{"type":"string"}}},"required":["files"]}'
```

The output of this run has `"structured":{"files":["src/sum.ts"]}`. If the model gives no correct value in five tries, the run ends with the status `schema_unmet`.

## What the exit codes mean

| Exit code | Result |
| --- | --- |
| 0 | Complete. This does not tell you that the answer is correct. |
| 1 | Not complete, or Mercury refused to start the run. |
| 2 | Incorrect command line. Mercury sent nothing to a model. |
| 130, 143, 129 | Stopped by a signal: `SIGINT` (`ctrl+c`), `SIGTERM`, `SIGHUP`. On Windows, `Ctrl+Break` gives 149. |

With `--format json` or `rows`, you get an outcome each time, also when Mercury does not start the run. The field `status` tells the reason:

| Status | Reason |
| --- | --- |
| `blocked` | [Nobody could answer](#a-run-says-that-nobody-could-answer) a question of a tool or of the model. |
| `failed` | Mercury or the provider had an error, for example `API Error: Not logged in`. Read `error.message`. |
| `time_limit`, `budget_limit` | The run reached `--max-time` or `--budget`. |
| `schema_unmet` | No correct value for `--schema` in five tries. |
| `loop_stopped` | Three failed tool calls with the same arguments. |
| `refused` | Mercury did not start: incorrect option, unknown model or session, a session that is open in a different window, or a slash command that needs the screen. |
| `interrupted` | You or the system stopped the run. |

## A run says that nobody could answer

The message is `Blocked on the operator: Bash asked for an answer nobody could give, so the run could not do what was asked`.

A run has no screen. If a tool call needs your permission, Mercury refuses it and tells the model. If no later tool call of that turn is successful, the run ends with the status `blocked` and exit code 1. Mercury still prints the answer.

If a later tool call is successful, the run ends with exit code 0. Standard error and `notices` then say `Bash was not approved; the run continued with other tools.`

Do one of these:

- To permit that command, add `--allowed-tools "Bash(git push *)"`.
- To let your own program answer, use [`mercury runner`](#let-a-program-operate-a-chat).
- To permit all commands, add `--sovereign`. Use it only where the agent can do no harm, for example in a container.

The model can also ask you a question. The message is then `Blocked on the operator: the run asked «Which database do you want?» and nobody could answer`. Put the answer in the prompt. Then run it again.

## Choose what a run can do

A run starts in Flow, as a chat does. In Flow, the agent works in the project without a question. These actions need your permission, so a run refuses them:

- `sudo`, `git push`, and commands that rewrite the git history
- a publication or a deployment
- a change outside the project
- what the ask rules of your settings name

| Option | Effect |
| --- | --- |
| `--mode default` | Refuses each edit and each command that can change something, unless a rule permits it. |
| `--mode dontAsk` | As `default`. Mercury also tells the model not to try a different method. |
| `--sovereign` | Permits all actions. A deny rule still refuses. |
| `--allowed-tools` | Permits what you list: `Read`, `"Edit(docs/**)"`, `"Bash(npm test *)"`. |
| `--block-tools` | Refuses what you list, in each mode: `"Bash(curl *)"`. |
| `--toolset Read Glob Grep` | Gives the model only these built-in tools, here to read and not to edit. MCP tools stay. |

The mode and the rules of your settings also apply to a run. A saved Sovereign mode does not. [Trust and permissions](TRUST.md) tells how to write a rule.

## A run does not read `MERCURY.md`

In a folder that you did not trust, a run works without `MERCURY.md`, project settings, skills, hooks and MCP servers. Standard error names the hooks and MCP servers that it left out. It says nothing about `MERCURY.md`. Deny rules and ask rules of the project still apply.

To trust a folder, start `mercury` in it one time and answer `Trust this folder?`. No command does this. On a computer without a screen, add the folder to `.mercury.json` in Mercury's home folder, `~/.quicksilver`:

```json
{ "projects": { "/home/me/repo": { "hasTrustDialogAccepted": true } } }
```

Write the full path that `pwd -P` prints. The entry also applies to each folder in it. If the project settings change later, a run uses the approved settings and says `Project settings changed`. To approve the change, run `mercury trust --yes`.

- `--brief-add "Answer in French"` gives a run instructions in any folder.
- `--lean` leaves out `MERCURY.md`, skills, extensions and hooks, also in a trusted folder. The model then has `Bash`, `Read`, `Edit` and `Write`.
- `--mcp servers.json` gives a run its own MCP servers. The file has the same form as `.mercury/mcp.json`.
- If you did not approve a project server, the run says `MCP server marsh (project) skipped: not approved`. Open Mercury in the folder to approve it.

## Set a time limit or a money limit

```sh
mercury run "Fix the failing test" --max-time 10m --budget 2.50
```

`--max-time` takes `600` (seconds), `90s`, `10m` or `1h30m`. When the time is up, Mercury stops the command or the reply that is not complete. It prints `Reached the maximum run time (10m)`.

`--budget` is in US dollars. The run ends after the model reply that reaches it, so the cost can be higher than the budget. Mercury counts only replies that have a known price. For a subscription or a local model, use `--max-time`.

Without these options, a run that makes no progress for 20 minutes ends with `unattended turn: no progress for 20m`. The variable `MERCURY_HEADLESS_IDLE_MINUTES` sets a different time, and `0` removes this limit.

Each of these limits gives exit code 1. The session stays. To continue it, run `mercury run "Continue" -c`.

## Continue a session, name it, or keep nothing

Each run is a saved session. The Session Manager and `mercury sessions list` show it.

| Option | Effect |
| --- | --- |
| `-c` | Continues the last session of this folder. |
| `-r <id>` | Continues the session with that id. A run does not accept a title here. |
| `--fork` | With `-c` or `-r`: continues in a copy. The first session does not change. |
| `--title "Nightly check"` | Sets the title of the session. |
| `--ephemeral` | Keeps no session. With `-c`, it reads the last session and adds nothing to it. |

The transcript is `projects/<folder>/<session id>.jsonl` in Mercury's home folder.

On macOS and Linux, `HOME=/tmp/empty mercury run "..."` gives a run an empty home folder. It then sees none of your settings, sessions and sign-ins. Put a provider key in the environment.

## Use a slash command in a run

`mercury run "/context"` prints the context table. `/review`, `/verify`, `/goal`, `/audit`, `/handoff`, `/compact`, `/seats` and all skills also work. `/handoff` and `/compact` need a session, so add `-c`.

Other commands need the screen: `The /config command is an interactive surface — it needs the foreground session and has no headless form.`

`/goal` works until the model reaches the goal. Set `--max-time` with it: `mercury run "/goal all tests pass" --max-time 1h`.

## Read a run while it works

`--format rows` prints one JSON object for each event, one on a line. The examples are lines from runs. They do not show all fields.

| Row | What it tells | Example |
| --- | --- | --- |
| `session` | First: the folder, model, mode, tools, MCP servers, commands and skills | `{"type":"session","schema":1,"version":"2.0.0","model":"claude-haiku-5-5","mode":"flow"}` |
| `turn` | Start of a turn. With `waiting`, the run waits for crewmates. | `{"type":"turn","state":"started","model":"claude-haiku-5-5","turn":1}` |
| `text`, `reasoning` | One full part of the reply | `{"type":"text","block":0,"text":"There is one TODO comment.","turn":1}` |
| `tool_call` | Tool call of the model | `{"type":"tool_call","tool":"Bash","input":{"command":"grep -rn TODO src"},"turn":1}` |
| `tool_start` | Start of the tool. `call_id` connects the tool rows. | `{"type":"tool_start","call_id":"toolu_17978924247422810","turn":1}` |
| `tool_update` | Progress of a shell command or an `Eval` cell | `{"type":"tool_update","tick":2,"source":"eval","line":"0","elapsed_s":1,"turn":1}` |
| `tool_result` | End of the tool: `ok`, `error` or `aborted` | `{"type":"tool_result","status":"ok","output":"src/sum.ts:2:  // TODO: refuse NaN","turn":1}` |
| `step` | End of one model reply, with its tokens | `{"type":"step","model":"claude-haiku-5-5","stop":"end_turn","usage":{"input_tokens":1200,"output_tokens":42},"turn":1}` |
| `wait` | Wait for the provider: `first_byte`, `retry`, `done` | `{"type":"wait","state":"retry","attempt":1,"of":10,"reason":"a 503","delay_ms":526,"http_status":503,"turn":1}` |
| `heartbeat` | Data from the provider that has no text | `{"type":"heartbeat","turn":1}` |
| `task` | Start, progress or end of a crewmate or of a background command | `{"type":"task","state":"ended","summary":"Crewmate \"Report at once\" completed","status":"completed"}` |
| `notice` | Warning or error | `{"type":"notice","level":"warning","text":"Bash was not approved; the run continued with other tools.","turn":1}` |
| `command_output` | Output of a slash command or a shell row | `{"type":"command_output","command":"echo from a shell row","text":"from a shell row","turn":2}` |
| `compaction` | [Compaction](CHAT.md) of the context | `{"type":"compaction","state":"ended","trigger":"auto","exit":"landed","tokens_before":70301,"turn":1}` |
| `mode`, `mission_updated` | New permission mode, or a change of the goal | `{"type":"mode","mode":"default"}` |
| `outcome` | Last: the object of `--format json` | `{"type":"outcome","schema":1,"status":"completed","answer":"There is one TODO comment.","turn":1}` |

A row with `parent_call_id` is from a crewmate. With a Claude subscription, there are also `rate_limit` rows.

When a background crewmate gives its report, the model gets a new turn. One run can then have two outcomes. Use the last one.

`--partial` adds the text while the model writes it: `block_start`, `text_delta`, `reasoning_delta`, `tool_input_delta`. A `retracted` row removes the text of one message.

### Send more than one prompt

With `--input rows`, a run reads prompts from standard input, one JSON object on a line. It ends when standard input closes.

```sh
printf '%s\n' '{"type":"prompt","id":"p1","content":"Summarize src"}' | mercury run --input rows --format rows
```

- Send a prompt. Wait for its `outcome`. Then send the next prompt. If you do not wait, Mercury can put two prompts in one turn with one outcome. The field `message_ids` of the `turn` row shows them.
- `content` is a string, or a list of `{"type":"text","text":"..."}` and `{"type":"image","media_type":"image/png","data":"<base64>"}`.
- A prompt with its own `"schema":{...}` always gets its own turn. `--schema` applies to the other prompts.
- `{"type":"shell","command":"git status"}` runs a shell command in the session.
- An incorrect row gives a `notice` with the code `input_refused`, and the run continues. A line that is not JSON ends the run. The last turn sets the exit code.

## Let a program operate a chat

`mercury runner` keeps a session open for your program. It uses JSON-RPC 2.0 on standard input and standard output, one message on a line. Your program sends prompts and answers the permission questions. This Python program is complete:

```python
import json
import subprocess

chat = subprocess.Popen(["mercury", "runner"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)


def send(message):
    chat.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
    chat.stdin.flush()


send({"id": 1, "method": "initialize", "params": {
    "protocol": 1,
    "host": {"name": "my-program", "version": "1.0"},
    "capabilities": {"holds_asks": True, "elicitation": False, "partial_rows": False}}})

for line in chat.stdout:
    message = json.loads(line)
    method = message.get("method")
    if method is None and message["id"] == 1:
        send({"id": 2, "method": "queue/add", "params": {"type": "prompt", "id": "p1", "content": "Push the branch"}})
    elif method == "permission/request":
        answer = input(f"{message['params']['reason']} y/n ")
        send({"id": message["id"], "result": {"outcome": "allow" if answer == "y" else "deny"}})
    elif method == "row" and message["params"]["type"] == "outcome":
        print(message["params"]["status"], message["params"].get("answer"))
        chat.stdin.close()
chat.wait()
```

It prints `Flow asks before git push: it publishes history. y/n`. After your answer, it prints the status and the last text of the model.

The runner takes these options of `mercury run`: `--model`, `--mode`, `--allowed-tools`, `--sovereign` and `--resume <id>`.

| Your program sends | The runner answers |
| --- | --- |
| `initialize`, always first | `{"protocol":1,"runner":{"version":"2.0.0","pid":123},"session_id":"..."}` |
| `queue/add` with a row of `--input rows` | `{"accepted":true}`, or `false` if it already has that id |
| `queue/withdraw` with `{"id":"p1"}` | `{"withdrawn":true,"text":"..."}` if the prompt still waits |
| `turn/interrupt` with `{}` | `{"interrupted":true}`, and then the outcome `interrupted` |
| `session/set_mode` with `{"mode":"default"}` | `{"mode":"default"}`. The mode changes immediately. |
| `session/set_model`, `session/set_effort` | `"at":"now"`, or `"at":"turn_end"` during a turn |
| `session/facts` with `{}` | The model, usage and context of the session |
| `session/rewind` with `{"user_message_id":"p1","mode":"code"}` | The files that it put back to their state before that prompt. This needs `"file_checkpoints":true` in `initialize`. |

- Rows arrive as `{"method":"row","params":{...}}`. They are the rows of `--format rows`.
- A permission question is the request `permission/request`. It has `tool_name`, `title`, `input`, `reason` and `suggestions`. Answer with its `id` and `{"outcome":"allow"}` or `{"outcome":"deny","message":"..."}`. The model reads your `message`. The runner waits until you answer.
- The ids of the runner also start at 1. A message with `method` is from the runner. A message without `method` is an answer to you.
- With `"holds_asks":false`, the runner refuses each question, as a run does.
- To end the session, close standard input. The exit code is 0 if the last turn is complete.

An incorrect message gets a JSON-RPC error. The code is `-32002` before `initialize`, `-32601` for an unknown method and `-32602` for an incorrect parameter. The code `-32010` is a refusal, and `data.kind` gives the reason. After three lines that are not JSON, the runner ends.

For an agent that uses MCP, see [Mercury as an MCP server](MCP-SERVER.md).

## Use Mercury in an editor

### VS Code, Cursor, Windsurf and VSCodium

Run `mercury bridge install` in a terminal. Then reload the editor window. The editor command `Mercury: Open Chat` opens a chat. Its keys are `ctrl+alt+m`, and `cmd+alt+m` on macOS. `mercury bridge uninstall` removes the extension.

### Zed and other editors

Add this to the settings of Zed. Then start a new thread with `Mercury`.

```json
{ "agent_servers": { "Mercury": { "type": "custom", "command": "mercury", "args": ["acp"] } } }
```

In a different editor that supports the Agent Client Protocol (ACP), set the command `mercury` with the argument `acp`.

### In each editor

An editor session starts in Default mode. Mercury asks before each edit and each command that can change something, and the editor shows the question. You can select Flow or a different model in the editor.

If the editor says `Authentication required`, run `mercury acp --login` in a terminal. Then sign in.

## Read usage, models and sessions in a script

| Command | Output |
| --- | --- |
| `mercury usage --json` | What each signed-in provider says about your usage |
| `mercury usage --history --days 30 --json` | Tokens and approximate cost by day, model and project, from the sessions on this computer |
| `mercury models --json` | Models that your sign-ins can use, with their ids and efforts |
| `mercury sessions list --limit 5` | Text, not JSON. The line of a session starts with its id. |
| `mercury sessions delete <id> --yes` | Deletes one session without a question |

## Run Mercury in CI

[Install](INSTALL.md) Mercury on the machine, put a provider key in the environment, and run one prompt. You do not need a sign-in.

```sh
export ANTHROPIC_API_KEY="$YOUR_CI_SECRET"
git diff origin/main... | mercury run "Review this change. List only defects." --model claude-haiku-5-5 --toolset Read Glob Grep --max-time 10m --budget 1
```

- Always write `--model`. A new machine has no settings, and the default model costs more.
- [Providers](PROVIDERS.md) lists the variable of each provider.
- The folder is not trusted on a new machine. See [A run does not read `MERCURY.md`](#a-run-does-not-read-mercurymd).

### Use a container

The `Dockerfile` in the source of Mercury builds an image for Linux x64. The image runs `mercury run` in `/work` as the user `mercury`.

```sh
docker build -t mercury .
docker run --rm -e ANTHROPIC_API_KEY -v "$PWD":/work mercury run "Summarize this repository" --model claude-haiku-5-5
```

Each container starts with an empty home folder, `/home/mercury/.quicksilver`. When you remove the container, its sessions go with it.
