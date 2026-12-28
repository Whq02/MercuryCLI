# Settings

<!-- answers: where are my settings, how to change one, which file wins, why Mercury asks each time, how MERCURY.md is read, settings for the model, permissions, theme, language, editor, sound, compaction and crewmates, does it send telemetry, what an error in settings.json does. -->

Most settings are rows of `/config`. They are also in files that you can edit. This page tells how to change a setting, which file wins, and which settings most users change. The page `SETTINGS-REFERENCE.md`, which Mercury writes itself, lists each key of `settings.json`.

## Change a setting

Open `/config` in a chat. `/settings` opens the same window.

1. To find a row, type a part of its name, for example `ping`. Then press `↵`.
2. Select the row with `↑` and `↓`.
3. Press `→` or `←` until the row shows the value that you want.
4. Press `↵`. Mercury saves the changes and closes the window. The chat says what changed, for example `set turn duration to off`.

To go back to the old values, press `esc` before you save. The first `esc` undoes all changes. The next `esc` closes the window. If you click outside the window, that also undoes the changes.

You can also ask for it in a chat, for example `never ask me before npm test, in all projects`. The agent then edits the file. In Flow and in Default mode, Mercury shows you the change first. In Sovereign mode it does not.

## Where the settings are

| File | What it contains |
| --- | --- |
| `~/.quicksilver/settings.json` | Your settings for all projects |
| `~/.quicksilver/.mercury.json` | Rows of `/config` that have no key in `settings.json`, for example `Theme` and `Crewmates at once`. The folders that you trust are also there. |
| `.mercury/settings.json` in a project | Settings for all users of the project. Add this file to a commit. |
| `.mercury/settings.local.json` in a project | Your own settings for this project. Git ignores this file. |

On Windows, `~/.quicksilver` is `%LOCALAPPDATA%\Quicksilver`. You cannot move this folder. If the variable `QUICKSILVER_CONFIG_DIR` names a folder that is not a profile, Mercury does not start and says `Set QUICKSILVER_CONFIG_DIR to ..., or unset it.`

If `MERCURY_CONFIG_DIR` names a Mercury 1.1 profile, for example `~/.mercury2`, Mercury opens the same profile in 2.0. If `MERCURY_CONFIG_DIR` names a different folder, the `mercury` command starts Mercury 1.1.11 while that version is on your computer. To start Mercury 2.0, remove the variable.

For a second set of settings and sign-ins, make a [profile](SESSIONS.md#profiles).

Two rows of `/config` apply only to the project that you are in: `Tips` and `Instruction profile`.

CAUTION: Do not write a key or a password in a settings file. Use `/logins`.

## Which file wins

If two files set the same key, the later file in this list wins:

1. your `settings.json`
2. `.mercury/settings.json` of the project
3. `.mercury/settings.local.json` of the project
4. `--config` on the command line, with a file or with JSON text
5. the file of an administrator, for example `/etc/mercury/managed-settings.json` on Linux

Lists do not replace each other. The permission rules of all files apply together.

A variable wins over all files, and an option of the command line wins over the variable. For example, `--model` wins over `MERCURY_MODEL`, and `MERCURY_MODEL` wins over `engine.model`.

To use a setting for one start:

```bash
mercury --config '{"engine": {"model": "claude-sonnet-5-6"}}'
```

`mercury --config-layers user` starts without the settings of the project.

## What a project cannot set

Your own files, your shell and your administrator decide where your prompts and your keys go. A project cannot. Mercury ignores these settings in `.mercury/settings.json` of a project, also after you trust the folder:

| Setting | Examples |
| --- | --- |
| the address of a provider | `ANTHROPIC_BASE_URL`, `MERCURY_OPENAI_API_BASE`, `compatProvider` |
| a key, or a command that gives a key | `OPENAI_API_KEY`, `credentials.keyCommands` |
| the account that a run or a chat can change to | `credentials.allowKey`, `credentials.allowSignIn` |
| a proxy or a certificate | `HTTPS_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` |
| your home folder, or the folder of Mercury 1.1 | `HOME`, `MERCURY_CONFIG_DIR` |
| your approval of the MCP servers of the project | `kit.trustProjectServers` |

If you need them for one project only, write them in its `.mercury/settings.local.json`. Mercury also ignores them there in two cases:

- Git tracks the file.
- The file was already in the project when you first started Mercury in it, and you trust only a folder above the project.

If Mercury ignores one of these settings, it says so one time in each chat, for example `ANTHROPIC_BASE_URL of shop not used`. If all users of a project need the same address or proxy, each user writes it in `~/.quicksilver/settings.json`.

The commands, the hooks and the MCP servers of the project still get its variables, for example `HTTPS_PROXY`. They do not get a variable from this table that starts with `MERCURY_`.

`records.retentionDays` in a project applies only to the chats of that project.

If you write one of these values in your own settings, it also applies in a project that has a different value:

- `true` for `guardrails.disableSovereignMode`, `guardrails.disableFlowMode`, `turns.loopGuard` or `crew.leases.requireOwned`
- the servers in `kit.permit`, or the models in `engine.roster`
- `deny` for `routing.openrouter.dataCollection`, or `true` for `routing.openrouter.zeroDataRetention`
- `false` for `routing.anthropic.messageThreads`
- `false` for `view.accountIdentity`

## Edit a file yourself

A name with `.` is a key inside a key. `engine.effort` is:

```json
{ "engine": { "effort": "high" } }
```

New permission rules apply immediately, also in a chat that is open. The model, the effort, the permission mode and the language apply to each new session.

Mercury adds the line `$schema` to your `settings.json`. With it, an editor can show you the keys and mark the errors.

## Settings of a project need your approval

A project can contain settings that you did not write. After a change, for example with `git pull`, Mercury does not use them immediately. The next start shows `Project settings changed` and tells what each change does:

```
RUNS UNASKED        a permission rule lets Bash(npm test) run without asking
PERMISSION RULES    guardrails.deny changed
```

Select `Use these settings` or `Keep the approved settings`. In a terminal, `mercury trust` shows the same list. Until you approve, the old settings apply.

A change that contains only deny rules, ask rules or a different language applies immediately. If it also contains an allow rule, a hook, a variable or a different model, all of it waits.

CAUTION: If the change also contains something else, for example an allow rule or a hook, approve it first. Before that, its new deny rules do not apply. The agent can then read those files and send them to the provider.

A change that you make in `/config`, in `/permissions` or on a permission card needs no approval. See [Trust and permissions](TRUST.md#project-settings-changed).

## Give the agent instructions: `MERCURY.md`

`MERCURY.md` contains instructions for each chat: the commands of the project, its rules, and where files are. Mercury sends it to the model when a chat starts. `/orient` lets the model read the project and write the file.

| File | Who uses it |
| --- | --- |
| `MERCURY.md` or `.mercury/MERCURY.md` in the project | all users of the project |
| `.mercury/MERCURY.local.md` or `MERCURY.local.md` in the project | only you. Git ignores this file. |
| `~/.quicksilver/MERCURY.md` | you, in all projects |
| `.mercury/rules/*.md` in the project, `~/.quicksilver/rules/*.md` | the same, with one file for each subject |

- If you start Mercury in a folder, it also reads the `MERCURY.md` of each folder above.
- The `MERCURY.md` of a folder below applies when the agent opens a file there.
- A rule file can start with `paths`. It then applies when the agent opens a file that agrees with a path:

```markdown
---
paths: ["**/*.ts"]
---
Use tabs in TypeScript files.
```

To include a different file, write `@` and its path, for example `@docs/style.md`. The path starts at the folder of the file that contains it. `@~/notes.md` starts at your home folder. A file that you include can include more files, to four levels. In a code block, `@` does nothing. If the file is outside the project, [Mercury asks you first](TRUST.md#allow-external-instruction-file-imports).

`/memory files` lists the files and tells when each one loads. If a project has no `MERCURY.md`, Mercury reads `AGENTS.md`, `CLAUDE.md` and the files of other tools. See [Compatibility](COMPATIBILITY.md).

## The model and the effort of a new chat

`/model` and `/effort` change the chat that you are in. They also save the choice for new chats. In `settings.json`:

```json
{ "engine": { "model": "claude-opus-5-6", "effort": "high" } }
```

The effort is `low`, `medium`, `high`, `xhigh` or `max`. [Models](MODELS.md) tells which model has which effort.

## Mercury asks me each time

Mercury asks because the permission mode is `Default`, or because no rule permits the action. Select a different mode, or permit the action:

- To change the mode, press `shift+tab` until the line above the composer says `flow on`. In Flow, Mercury edits the project and runs its commands without a question. To set the mode for new chats, use the row `Default permission mode` of `/config`.
- To permit the action in this project, select `Yes, and don't ask again for ...` on the card.
- To permit the action in all projects, open `/permissions` and select `Add a new rule…`. Then save the rule in `User settings`.

In `settings.json`:

```json
{
  "guardrails": {
    "allow": ["Bash(npm test)", "Bash(git commit *)", "Edit(src/**)"],
    "ask": ["Bash(docker *)"],
    "deny": ["Read(**/*.env)"]
  }
}
```

A deny rule wins over an ask rule, and an ask rule wins over an allow rule. The form of the rule is important:

| Rule | What it applies to |
| --- | --- |
| `Bash(npm test)` | only this command, with no more words |
| `Bash(npm *)` | `npm` with any words after it, or with none |
| `Read(secret.txt)` | each file with this name, in the folder where Mercury started and below it |
| `Read(~/notes/**)` | all files below `notes` in your home folder |
| `Read(//etc/hosts)` | `/etc/hosts`. A path from the root of the disk starts with `//`. |
| `Read(/docs/**)` | files below `docs` in the project, if the rule is in a file of the project |

CAUTION: Write `Bash(npm *)`, not `Bash(npm:*)`. Mercury ignores a rule with `:*` and tells you when it starts.

[Trust and permissions](TRUST.md) has more forms. It also tells which commands Mercury refuses in Flow and in Default mode.

## The theme, the motion and the side cards

| What you want | What to do |
| --- | --- |
| different colours | Open `/appearance` and select a theme. |
| no motion | Set the row `Motion` of `/config` to `off`. |
| a chat in the full width | Type `/zen`. The same command shows the side cards again. |
| no email address and no keys beside the chat | Set the row `Account identity` of `/config` to `hidden`. `/logins`, `/accounts` and `/health` can still show them. |

See [Your terminal](TERMINAL-PROFILE.md).

## The language of the answers

1. Open `/config`. Then select the row `Language`.
2. Press `→`. A line opens for your text.
3. Write the language, for example `Deutsch`. Then press `↵`.
4. Press `↵` again to save.

The model answers in that language after `/clear` and in each new chat. In `settings.json`:

```json
{ "voice": { "language": "Deutsch" } }
```

The screens of Mercury are only in English. The language of your voice is a different setting: see [Voice](VOICE.md).

## The keys of vim, and your own editor

`/vim` turns the keys of vim in the composer on or off. The row in `/config` is `Editor mode`.

`ctrl+x ctrl+e` opens your prompt in your own editor. Mercury uses the editor in the variable `VISUAL`, or else in `EDITOR`.

## The sound at the end of a turn

When a turn ends while you are in a different window, Mercury uses the bell of the terminal. To stop that, set `Ping` to `off` in `/config`. In `settings.json`:

```json
{ "view": { "ping": false } }
```

## Work with all windows closed

By default, your chats stop when you close the last terminal and no phone is connected. To let the chats and their crewmates continue, set `Work with all windows closed` to `on` in `/config`. This setting applies to all projects of the profile.

`/exit` and `/restart` still stop the chat. `mercury daemon stop` stops all chats. See [What stops when you close a window](SESSIONS.md#what-stops-when-you-close-a-window).

## When the context is full

Before the context is full, Mercury makes a summary of the older part of the chat. Two rows of `/config` control that:

- `Auto-compact`: with `off`, Mercury makes the summary only when the context has no space left. You can use `/compact` before that.
- `Auto-compact window`: the size at which Mercury makes the summary, for example `300k`. With `auto`, Mercury selects it for the model.

See [The chat](CHAT.md#the-context-is-full).

## A limit for the cost of a chat

Two keys in your `settings.json` watch what a chat costs on an API key, in US dollars. The cost includes its crewmates. Without them, there is no limit.

```json
{ "session": { "warnCost": 5, "maxCost": 20 } }
```

- `session.warnCost`: when the cost of the chat reaches this value, the chat says so one time.
- `session.maxCost`: when the cost of the chat reaches this value, the chat sends no more requests. To go on, write a higher value and send your message again.

The chat stops after the reply that reaches your cost limit. The final cost can be higher, but the difference is small. For a run, you can also use [`--budget`](AUTOMATION.md).

## Crewmates at once

`Crewmates at once` in `/config` is 16 by default, and less on a computer with less than 16 GB of memory. If the agent starts more crewmates, they wait. See [Crewmates](CREW.md#how-many-crewmates-can-work-at-once).

## Variables for Mercury and its commands

`environment.values` in your own settings sets variables for Mercury and for each command that the agent runs. In the settings of a project, a variable applies only to the commands, the hooks and the MCP servers of that project. Only a variable that starts with `MERCURY_` can also apply to Mercury, and [not all of them](#what-a-project-cannot-set).

```json
{ "environment": { "values": { "NODE_ENV": "test" } } }
```

## Does Mercury send telemetry?

No. Mercury sends no usage data and no error reports, and it has no setting for that. It sends a report only if you write one with `/feedback` and send it. Your prompts and the files that the agent reads go to the provider of your model.

Mercury also asks GitHub if there is a new release. To stop that, set the variable `MERCURY_UPDATE_NOTICE` to `0`.

## A settings file has an error

Mercury starts also with an error in a settings file. A card shows the file, the key and the reason.

| Error | What Mercury does |
| --- | --- |
| The file is not correct JSON, for example `,` is missing. | It ignores this file. The other files apply. |
| A value is incorrect, for example `"ping": "no"`. | It ignores that value. The rest of the file applies. |
| A key does not exist. | It ignores that key. `Remove these fields, then continue` deletes the key from the file. |
| A permission rule is incorrect, for example `bash(ls)`. | It ignores that rule. The other rules apply. |

`mercury run` writes the error on a line that starts with `▲ settings:`. If it cannot read a settings file, it stops. If the error is in a value, a key or a rule, it continues. `mercury health` shows the error in the row `Settings`.

If you make an error in the file while a chat is open, the chat keeps the last correct settings. A new chat in the same window also uses them. If Mercury has no correct settings for that file, the new chat does not start.

To start again without your settings, close Mercury and rename `settings.json`. Your sign-ins and your chats stay.
