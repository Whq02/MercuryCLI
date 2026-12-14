# Settings

Mercury stores settings in JSON files, edited in `/config` or through
`/model`, `/effort`, `/permissions`, `/memory` and the MCPs & Skills menu.

This page covers the grouped keys you can set in a file. The Boot Menu and
`/config` also keep machine and session choices of their own (such as
**DuckDuckGo page scraping**, on by default, **Session Manager**, and
**Helper model** and **Helper model for compaction** in
[LOCAL-SETUP.md](LOCAL-SETUP.md#the-helper-model)); not
every screen row is a key in `settings.json`. In `/config`, typing any
printable character (including `j` and `k`) filters the rows immediately; arrow
keys and `PageUp`/`PageDown` move the selection. `/config`'s header counts
the rows you set: a settings file names the row's key, or a saved choice
differs from Mercury's default.

## Files and precedence

From lowest to highest priority:

1. `<config home>/settings.json`: your defaults, across projects. The home
   is `~/.mercury` unless `MERCURY_CONFIG_DIR` names another directory.
2. `<project>/.mercury/settings.json`: shared project settings.
3. `<project>/.mercury/settings.local.json`: your settings for this project.
4. `--config <file-or-json>`: settings supplied to this launch.
5. Managed policy: the administrator's settings, including
   `managed-settings.json` and platform-managed policy.

Objects merge by key and arrays combine, with repeated scalar entries kept
once. A scalar in a higher-priority source wins. A running session reads an
edit to any of these files as it lands, including a `.mercury/` folder created while
the session runs (a rule a permission card saves into it is
honoured on the next call). `--config-layers user,local` selects which
of the three user-owned sources load; flag settings and managed policy still
apply. Permission denies and managed locks remain binding.

**Profiles**, the row under Boot Menu on the home screen, makes a second
config home beside the first (`~/.mercury2`) and a `mercury2` command that
starts Mercury in it. A profile has its own logins, settings, history and
memory; the program, downloaded browser builds and your project folders, their
instruction files among them, are shared, and every profile reads your own
`MERCURY.md` and `rules` folder from the first home. Each new profile starts on
the next critter
(crab, octopus, jellyfish, clam, then round again) until you pick one with
`/critter`, and with the permission mode the first profile has saved: the Boot
Menu's Sovereign mode row and the default permission mode of `/config`. From
then on each profile keeps its own. With that row carried, the new profile
shows Sovereign mode's launch warning each time it starts in Sovereign mode in
a terminal, until you accept it there; a prompt run without a terminal shows
none. Removing a profile there deletes its command; its folder, logins
included, stays on disk until you delete it, and a profile created again over
it keeps what it holds. A profile is known by where its folder stands: beside
the first home, under the first home's name with the profile's number on the
end, and in the first home's list. A folder that is deleted and made again by
its command is still that profile, and a folder there that the list does not
hold shows on the Profiles page under its number, where `n` puts it back. Each
profile command carries a managed marker so updates can refresh it; remove that
marker line to keep a hand edit.

Mercury writes an editor-schema pointer as `$schema` in your settings file.
The schema at `<config home>/schema/settings.schema.json` belongs to the
installed build and works offline. Use it for completion and validation.
A value Mercury cannot read, and a key it does not know, is named where
settings faults are reported: the health check's Settings row, the chat's
settings notice, one line in the chat at the start of the next turn (said
once, and again only if the fault goes away and comes back), and one
`settings:` line on stderr at the start of a headless run; the rest of the
file still applies. A file that does not parse at all is left out whole at
launch; a file that stops parsing while a session is open keeps its last good
settings in force (its hooks and rules keep working) and the line says so,
until the file reads again.

Settings that execute project commands still require workspace trust
([TRUST.md](TRUST.md)). Keep secrets in `/logins` or a credential helper,
not in a shared project file.

A headless run in a folder without a trust grant takes only the deny and ask
rules of the two project files. Hand such a run a settings file with
`--config <file>`.

For example:

```json
{
  "engine": { "effort": "max", "reasoning": true },
  "guardrails": {
    "mode": "default",
    "allow": ["Bash(bun run typecheck)"],
    "ask": ["Bash(git push *)"],
    "deny": ["Read(~/.ssh/**)"]
  },
  "memory": { "pinnedLimit": 8000 },
  "view": { "ping": false },
  "patience": "patient"
}
```

## Model and reasoning

| Key | What it sets |
| --- | --- |
| `engine.model` | The model id or family word saved by `/model`. Choose from the live catalogue; `--model` and `MERCURY_MODEL` can override the saved default. When `<config home>/settings.json` cannot be written, `/model` says `not saved as your default — try again` and writes the file and reason to the debug log. |
| `engine.effort` | `low`, `medium`, `high`, `xhigh` or `max`, also saved by `/effort` or `ctrl+e` in `/model`. Each model uses the levels its provider supports; a failed write to `settings.json` says `not saved as your default — try again` in the picker footer or receipt and writes the detail to the debug log. |
| `engine.reasoning` | Whether thinking is requested, on every provider that reads it (Anthropic, Z.AI where thinking-locked models keep it on, and the OpenAI-compatible chat roads; GPT models take the effort dial instead). A model that always reasons keeps its own rule. |
| `engine.agent` | The agent definition used for the session; `--agent` chooses one for a launch. |
| `engine.roster` | A list limiting which models can be selected. |
| `engine.disabledProviders` | A list of provider families to switch off. Their rows leave `/model` and `mercury://models`, their bare family words stop resolving, their stored keys remain untouched, and a session already running on a disabled family keeps running; `/health` records the disabled families and any unknown names as info. |
| `engine.backups` | The backup engines, in order. When the engine in use cannot answer a turn (its provider overloaded past the retry ladder, unreachable, refusing the sign-in after a refresh, or no longer serving the model), the turn hops to the first backup, then the next, each tried once per turn, and says so in one line. A `--backup-model` heads the list. With no list nothing changes. |
| `engine.pins` | An object mapping known canonical Anthropic model ids to the ids your endpoint serves. |
| `engine.sessionDefaults` | Whether the home screen and board show the model-default key; on unless set to `false`. |
| `engine.usageNotice` | Usage notice to the model: with it on, the model is told when the session's usage window or spending limit is near (80% and 90%); off, the model is told nothing and only you see the meters. |

A resumed chat keeps its model and effort unless the launch explicitly
chooses them. [ENGINES.md](ENGINES.md) describes provider routing;
[SESSIONS.md](SESSIONS.md) describes saved defaults and resumes.

### Model facts

`models` is keyed by the full model id, including its provider or
endpoint prefix. State only the facts you know; omitted fields keep the
provider's or model table's facts. These entries do not sign in a provider
or make an unavailable model selectable.

| Key under `models.<id>` | What it states |
| --- | --- |
| `contextWindow` | The context window in tokens, a positive integer. |
| `maxOutputTokens` | The output ceiling in tokens, a positive integer; on Amazon Bedrock, the output limit each request asks for ([ENGINES.md](ENGINES.md)). |
| `prices.input`, `prices.output` | Input and output prices in USD per million tokens; zero is allowed. |
| `prices.cacheRead`, `prices.cacheWrite` | Cache-read and cache-write prices in USD per million tokens. |
| `efforts` | The supported words from `none`, `minimal`, `low`, `medium`, `high`, `xhigh` and `max`. |
| `images`, `reasoning` | Whether the model accepts images and supports reasoning. |
| `thinkingBudget` | The thinking-token cap, a positive integer, sent only on a wire that documents one (Qwen's `thinking_budget`); with it stated, the effort dial stays off that request. |

A lower window or output value, an omitted effort rung, or `false` cannot
remove a capability already recorded for that model. Other stated facts,
including prices, still apply. `models._default.<family>` accepts
the same fields for unknown model ids in that family and fills only facts
that have not been stated. An explicit model entry takes priority over the
family default.

## Custom endpoints

`compatProvider` names custom endpoints in user, launch or managed-policy
settings. Project settings cannot redirect their credentials. Each map key
is 1–32 lowercase letters, digits or hyphens; select a model as
`compat/<name>/<id>`. A single endpoint block names `default` and uses
`compat/<id>`.

| Key | What it sets |
| --- | --- |
| `compatProvider.<name>.baseUrl` | The HTTP(S) API base, without credentials, query or fragment. |
| `compatProvider.<name>.label` | The endpoint name shown in the model picker and Logins. |
| `compatProvider.<name>.keyCommand` | A shell command supplying the API key for this endpoint (10 s timeout, cached for the process, 30 s back-off after a failure, invalidated on HTTP 401). |
| `compatProvider.<name>.models` | Vendor model ids. Without a list, named endpoints read `/models` when catalogue traffic is on. |
| `compatProvider.<name>.headers` | Extra request headers; credential and transport headers are reserved. |
| `compatProvider.<name>.sessionAffinityHeader` | A header carrying the session id on model requests. |
| `compatProvider.<name>.dialect` | `chat-completions` (default), `responses`, `ollama`, `lmstudio`, `vllm`, `sglang` or `llamacpp`; server dialects use their Chat Completions profiles. |
| `compatProvider.<name>.hostPodId` | Links the endpoint to its hosted machine. Written by `/llmhost`; users do not set it. |

`/logins compat/<name>` stores a key for that endpoint alone.
`MERCURY_COMPAT_<NAME>_API_KEY` takes precedence: uppercase the name and
replace hyphens with underscores. The default endpoint also honours
`MERCURY_COMPAT_API_KEY`, `MERCURY_COMPAT_BASE_URL`,
`MERCURY_COMPAT_LABEL` and `MERCURY_COMPAT_MODELS`.

## Video generators

`videoProvider` configures named generators for the `Video` tool in user or
project settings. The `Video` tool is added to the roster when at least one
generator is configured; if you configure more than one, calls must pass
`provider` to select one. Store the API key with `/logins minimax`, never in
this setting ([VIDEO.md](VIDEO.md)).

| Key | What it sets |
| --- | --- |
| `videoProvider.<name>.kind` | The generator family: `minimax`. |
| `videoProvider.<name>.model` | The generator's model id, for example `MiniMax-H3`. |
| `videoProvider.<name>.baseUrl` | Optional. An HTTPS origin without a path, query or credentials; defaults to the vendor's API base. HTTP is accepted only for a loopback provider. |

## Local media

`media` configures the bundled `mercury-media` extension for local image and
video generation ([MEDIA.md](MEDIA.md)). The `/config` rows **Default image
model** (`media.imageModel`) and **Default video model** (`media.videoModel`)
edit `imageModel` and `videoModel` in `<media.root>/config.json`, never in
`settings.json`.

| Key | What it sets |
| --- | --- |
| `media.enabled` | Enables the bundled local media extension; `false` by default. |
| `media.root` | The absolute path of the media folder holding the runtime, models, config and logs; defaults to `~/.mercury/media`. |
| `media.serverPath` | Optional absolute path to a development `server.js`, honoured in user settings only. |
| `media.host` | The rented machine that runs image and video generation, chosen on the runtime row of `/imagesetup`; empty or absent runs them on this computer. |

## Phone

[Pair a phone](PHONE.md) with `/phone on`. Only user settings supply these values.

| Key | What it sets |
| --- | --- |
| `phone.app` | Optional folder for a custom build with `index.html` and `install.html`. By default Mercury serves the app it includes. Run `/phone on` again after rebuilding a custom app. |
| `phone.port` | Local port for the phone door, 1024 to 65535. Default: 4126. |

## Swarm

The live [crew board](CREW.md#live-crew-board) is always on. This key, read from user settings only, shows or hides Crew chat messages, the board's messages in the chat. They are shown in new sessions by default; `/swarm off` hides them for a session and `/swarm on` shows them again. Resumed sessions keep their choice. The Swarm row in `/config` sets this key. The board costs context in every session, whichever way the key is set.

| Key | What it sets |
| --- | --- |
| `swarm.enabled` | Shows Crew chat messages, the crew board's messages in the chat; on by default, `false` hides them in every session. The board itself stays on and every crewmate is on it, whichever way this is set; `/swarm off` hides the messages for one session. |

## Cloud runners

`mercury cloud` starts work on a Linux machine you rent or own; see [CLOUD-RUNNERS.md](CLOUD-RUNNERS.md). These keys are read from user settings only, so a project's settings cannot turn cloud runners on or widen what a cloud crewmate may spend.

| Key | What it sets |
| --- | --- |
| `cloudRunners.mode` | Who may start a runner with `mercury cloud ci` or `mercury cloud agent`: `off`, the default, refuses; `ask` requires your confirmation at a terminal and refuses without one, except for CI covered by a budget or manual grant in `/cloud`; `auto` allows starts without asking, even outside those grants. |
| `cloudRunners.seat.targets` | The targets a [cloud crewmate](CLOUD-RUNNERS.md#cloud-seats-on-a-sessions-crew-board) may be launched on in `auto` mode: a list, each target written as the launch names it (`box:NAME`, `modal`, `vast`). |
| `cloudRunners.seat.modelBudgetUsd` | In `auto` mode, the most a cloud crewmate's launch may ask for as its model budget, in US dollars, and the budget of a launch that names none. |
| `cloudRunners.seat.maxCalls` | The same for the number of model calls, a whole number. |
| `cloudRunners.seat.maxSeconds` | The same for how long the machine may run, in whole seconds. |
| `cloudRunners.seat.capUsd` | The same for the compute cap of a Modal target, in US dollars. |

In `auto` mode a cloud crewmate is launched only inside these ceilings, and a ceiling you have not written refuses the launch. In `ask` mode each launch shows its figures on a card and waits for your yes.

## Fold queue

The [fold queue](CREW.md#folding-worktrees-back) merges finished worktrees back
onto the branch they were cut from. None of these keys has a row in `/config`.

| Key | What it sets |
| --- | --- |
| `fold.auto` | Automatically fold a finished crewmate's isolated worktree back onto the branch it was cut from; `false` by default. A launch's `merge_back` parameter takes precedence; a worktree cut from a detached HEAD or frozen with `worktree_at` is skipped. |
| `fold.verifyCmd` | Shell command run on the merged tree before the target branch moves. A non-zero exit sets the lane aside on `mercury/lane/<laneId>` with the target branch untouched; when unset, a fold lands without running a command. |
| `fold.verifyTimeoutSeconds` | Seconds `fold.verifyCmd` may run before it is ended and the lane is set aside; `1`–`86400`, `1800` by default. |
| `fold.autoReconcile` | On a text conflict, launch one foreground crewmate leased on the conflicted files alone to resolve it, landing only through verification; `true` by default. |
| `fold.batchSize` | Waiting lanes one fold may merge in order and verify together with a single run of `fold.verifyCmd`; `1`–`16`, `5` by default (`1` verifies one lane at a time). On failure or timeout the queue bisects the batch, sets the failing lane aside and lands the rest. |

## Crew leases

Enforced [file leases](CREW.md#file-leases) read this key from settings. It has
no row in `/config`.

| Key | What it sets |
| --- | --- |
| `crew.leases.requireOwned` | Require every agent to write inside the repository only under its own leases; `false` by default. Scratchpads and paths outside the repository still follow ordinary permission rules. |

## Permissions

| Key | What it sets |
| --- | --- |
| `guardrails.mode` | The saved posture: `default`, `dontAsk`, `implement`, `sovereign`, `flow` or `apollo`. Availability and consent still apply at entry. |
| `guardrails.allow` | Tool rules that allow a matching action without a question. |
| `guardrails.ask` | Tool rules that require confirmation in a posture that asks. |
| `guardrails.deny` | Tool rules that refuse a matching action. A deny wins over an ask or allow. |
| `guardrails.reasons` | An object keyed by a rule's exact spelling, with the explanation shown on its refusal or consent card. |
| `guardrails.managedOnly` | When set by managed policy, restricts permission rules to that policy. |
| `guardrails.disableSovereignMode` | Closes Sovereign mode. |
| `guardrails.disableFlowMode` | Closes Flow. |
| `guardrails.sovereignConsentSeen` | Records acceptance of the Sovereign consent card. Checked-in project settings cannot grant it. |

Rules use `Tool(pattern)`: `Bash(bun run typecheck)` is one exact command,
`Bash(bun run *)` covers that command prefix and its arguments,
`Read(~/docs/**)` covers a path, and `WebFetch(domain:example.com)` covers a
host. A path pattern takes alternatives in braces: `Read(~/{work,notes}/**)`
covers both folders. A bare tool name covers every use of that tool.
`/permissions` shows where each rule came from.

In a path pattern, `//` starts at the root of the file system
(`Read(//etc/hosts)`), `~/` at your home folder, and `/` at the folder the
settings file belongs to: the project folder for a project's
`.mercury/settings.json` and `.mercury/settings.local.json`, and the folder
that holds the file for any other settings file, so the config home for your
own `settings.json`. A pattern without these, such as `secret.txt`,
`./secret.txt` or `**/*.env`, is read from the folder Mercury started in. When
a rule's single `/` names a folder that is not there but is a folder at the
root of the file system, Mercury names the rule at start and gives its `//`
spelling. On Windows the same holds for a path written the way Git Bash spells
it: `Read(/c/Users/you/secret.txt)` is named, with
`Read(//C:/Users/you/secret.txt)` as the spelling that reaches the file.

## Instructions, files and memory

| Key | What it sets |
| --- | --- |
| `briefs.profile` | `auto` loads the instruction and rule files other tools left in a project when its instruction chain has no `MERCURY.md` ([COMPATIBILITY.md](COMPATIBILITY.md#project-instructions) lists them); `native` loads Mercury instruction files only. A `MERCURY.local.md` is a personal layer; it does not stop `auto` loading them. |
| `briefs.exclude` | Instruction-file glob patterns or absolute paths to skip; managed instructions cannot be excluded. |
| `briefs.git` | Whether the model receives Mercury's git instructions. |
| `files.honourGitignore` | Whether file suggestions respect `.gitignore`. |
| `files.suggester` | A file-suggestion helper, shaped as `{ "type": "command", "command": "…" }`. |
| `records.retentionDays` | Retention for recordings and tool results, in days; 30 by default. Session transcripts are not aged out by this sweep. `0` turns transcript writing off: no new transcript is written and no lineage entry is written, and the ones already on disk stay. |
| `memory.enabled` | Mneme memory is on unless this is `false` (`/config` row **Memory**; `/memory off` and `/memory on` write it to your settings). A chat that is already running follows it from your next message: nothing is recalled or saved, the memory tools are no longer offered, and the memory page with your pinned rules leaves the prompt. The library on disk is kept ([MNEME.md](MNEME.md)). |
| `memory.directory` | A custom memory directory. Checked-in project settings cannot choose it. |
| `memory.pinnedLimit` | The pinned shelf's text limit in characters, at least 1000; 8000 by default. Every pinned rule still loads above the limit. |
| `memory.startLimit` | How much memory text rides at the start of a session (`# Memory at start`) beyond the pinned rules, in characters, at least 1000; 4000 by default (`/config` row **Memory at start, beyond the pins**). The pinned rules always ride whole and never count against it; the allowance takes the facts and earlier notes most relevant to the branch, the files touched lately and the last note. What is left out is a Recall away. |
| `memory.embeddingModel` | Which embedding model memory ranks recall by meaning with (`/config` row **Memory recall ranking**), beside the word match: a model name this install carries (`bge-base-en-v1.5`, the shipped default), or the path of a `.gguf` file. A name or path that resolves nowhere leaves memory on `word match only`, and the front page says so. |
| `memory.journal` | The session journal, off by default: when `true`, at session end the model writes a brief entry (where the project is, the queued backlog, the constraints you set) into `<config home>/projects/<project>/journal/journal.md` in the Mercury home beside the project's memory, never under the project tree, never pushed, synced or shared by Mercury. |
| `memory.journalOnEntryPage` | `true` hands the journal's last entry to the model at session start on its `# Lineage` entry page; off by default. What the model reads at entry travels to the engine's provider with the request ("never uploaded" means Mercury itself never pushes, syncs or shares the journal). |
| `memory.tellEngineSwitch` | `true` tells the model when its model is switched: one line reaches it at the switch naming the new model, the time with its time zone, and instructing it to include the zone when repeating the time. Off by default: a switch is invisible to the model (the `/model` rows stay your record, and if you ask which model is running, the model reads the live session record at `mercury://seat`). |
| `workspace.worktree.symlinkDirectories` | Directories linked into a managed worktree; a folder named here is a link to the checkout's where it would otherwise be cloned. |
| `workspace.worktree.sparsePaths` | Paths included in a managed sparse worktree. |
| `workspace.worktree.prepare` | A shell command run inside every new worktree after git makes it and before any seat uses it; a failure is named on the row. |

Project conventions belong in `MERCURY.md` or the project's `AGENTS.md`.
A personal `MERCURY.local.md` loads after the guide. Memory records what was
learned across sessions; [MNEME.md](MNEME.md) describes its tools and shelf.

## Credentials, environment and attribution

| Key | What it sets |
| --- | --- |
| `credentials.keyCommand` | A shell command supplying an Anthropic API key (10 s timeout, cached for the process, 30 s back-off after a failure, invalidated on HTTP 401). Project-scope helpers wait for workspace trust. |
| `credentials.keyCommands` | A map of provider family names (`openai`, `openrouter`, `orcarouter`, `gemini`, `moonshot`, `deepseek`, `xai`, `meta`, `mistral`, `nous`, `zen`, `minimax`, `together`, `cohere`, `groq`, `melious`, `cerebras`, `fireworks`, `qwen`, `devin`, `bedrock`, `huggingface`, `local`, `zai`, `anthropic`, or `compat/<name>`) to shell commands supplying their API keys, under the same timeout, cache, back-off, 401 invalidation and workspace-trust rules. |
| `credentials.organisation` | The required organisation for Anthropic sign-in. |
| `credentials.zaiCodingPlanSignInAtOwnRisk` | `true` turns on the Z.AI GLM Coding Plan sign-in, at your own risk: it makes an API key in your Z.AI account, and whether Z.AI bills that key to your Coding Plan or pay-as-you-go is not yet known. Off by default; read from your own `settings.json` only, never from a project's `settings.json` or `settings.local.json`. A Coding Plan key pasted into `/logins zai` works without it. |
| `environment.values` | Environment variable names and values for Mercury; string, number and boolean values become strings. `MERCURY_CONFIG_DIR`, `MERCURY_HOME` and `PROGRAMDATA`, in any letter case, are taken only from your own `settings.json`, `--config` and managed policy, never from a project's `settings.json` or `settings.local.json`. |
| `credit.mercury` | `true` adds Mercury's attribution to commits and pull requests. Off by default. |
| `credit.lines.commit`, `credit.lines.pr` | Your own attribution text for commits and pull requests. A member that is set is used as written and takes precedence over `credit.mercury`; an empty string adds no line. A member left unset follows `credit.mercury`. |

## MCP servers, hooks and extensions

MCP server definitions live in `.mercury/mcp.json` for the project;
`mercury mcp` manages them. The `kit` keys govern selection and policy, not
the server definitions themselves.

| Key | What it sets |
| --- | --- |
| `kit.trustProjectServers` | Approves project-defined MCP servers without an individual approval card. Read from your user and local settings only; a checked-in project settings file cannot set it. |
| `kit.projectOn`, `kit.projectOff` | Project MCP servers approved or disabled in this settings source. An approval is written as `name#digest`, keyed to the server's definition as written; a bare name approves the current definition once and is rewritten in that form. Read from your user and local settings only. |
| `kit.permit`, `kit.deny` | Server policy entries. Each entry names exactly one of `serverName`, `serverCommand` (an argument array), or `serverUrl`. Denies take precedence. |
| `kit.managedOnly` | When set by managed policy, uses only that policy's server allowlist. |
| `events.hooks` | The hooks, by event: one entry per hook with its own match; [HOOKS.md](HOOKS.md) defines the events and the entry. |
| `events.disabled` | Turns off every hook that is not managed; in the managed layer, every hook. |
| `events.managedOnly` | In the managed layer, runs only the managed layer's hooks. |
| `extensions.enabled` | Extension ids and their enabled state. |
| `extensions.wanted` | Requested extensions, each with `name`, `source` and optional `ref`. |
| `extensions.blocked` | Extension ids or source labels on the blocklist. |
| `extensions.options` | Non-secret option values grouped by extension id and option name. |
| `extensions.exclusive` | A managed lock: `true` for every customization surface, or a list drawn from `skills`, `agents`, `hooks`, `mcp`. |

[KIT.md](KIT.md) explains the per-repository menu and the session's dials;
[EXTENSIONS.md](EXTENSIONS.md) explains manifests, sources and approval.

## Appearance and input

| Key | What it sets |
| --- | --- |
| `voice.language` | The language the model should use in its replies. This is not the speech transcriber's choice. |
| `activity.tips.enabled` | Whether activity tips are shown. |
| `activity.tips.words` | Custom tips: `tips` is a string list and `excludeDefault` chooses whether the built-in tips also appear. |
| `activity.verbs` | Custom activity verbs: `verbs` is a string list and `mode` is `append` or `replace`. |
| `activity.progress` | The ring in the terminal tab while a turn runs: `false` turns it off, `true` keeps it on where the terminal draws one; unset, the terminal's own capability decides. `/config`'s Terminal progress bar row reads it and names it when set. |
| `view.files` | Shows the `files` panel in the side rail. |
| `view.modelPicker.centred` | Centres the model picker; `false` places it at the left edge. |
| `view.syntaxOff` | Disables syntax colouring. |
| `view.reducedMotion` | Suppresses authored animation. |
| `view.backgroundKey` | Enables the key that backgrounds a running shell command. |
| `view.firstRunCards` | First-run card placement: `centred` or `top-left`. |
| `view.ping` | Pings the terminal when a chat finishes while you are away; on unless `false`. |
| `view.accountIdentity` | Shows the signed-in account on the screens; `false` takes every address, username and key tail off them (for a recording) and leaves the account word. The Logins screen, `/accounts` and the health report still name the account. On unless `false`. |
| `view.zen` | Zen mode: `true` hides the left and right side rails and the chat takes the full width of the terminal. Off unless `true`; `/zen` flips it and the Zen mode row of `/config` shows it. |
| `context.wayBack` | Shows the way-back hint beside a notice. |
| `input.suggestions` | Enables prompt suggestions. |
| `apollo.preflightQuestions` | Apollo's interview budget, 1–20 questions, 7 by default. |

## Shell, patience and provider routing

| Key | What it sets |
| --- | --- |
| `shell.kind` | The default shell tool: `bash` or `powershell`. |
| `shell.engine` | `system` (on macOS and Linux the bash Mercury ships, then the system's bash) or the persistent `brush` engine. |
| `shell.sessions` | The live shell-engine session ceiling, 1–64, 8 by default; the main conversation owns one. |
| `shell.filterOutput` | Filters a command's output before the model reads it: progress-bar redraws collapse to their last line, package-manager install chatter is dropped, runs of identical lines fold to one with a count, and a footer names what was left out and the file holding the raw output. Off by default. |
| `turns.loopGuard` | Allows the loop guard to end a turn after a repeated cycle is detected twice; off by default. |
| `patience` | `normal`, `patient`, or the custom object below. |
| `routing.openrouter.dataCollection` | `deny` by default, or `allow`. |
| `routing.openrouter.requireParameters` | Requires support for every request parameter; `true` by default. |
| `routing.openrouter.allowFallbacks` | Permits OpenRouter provider fallback; `true` by default. |
| `routing.openrouter.zeroDataRetention` | Requires zero data retention; `false` by default. |
| `routing.openai.transport` | The OpenAI API-key road's transport: `http` by default, or `websocket`: one connection per conversation that sends only the new input against the previous response and falls back to `http` on any connect or stream fault before the response begins. |
| `routing.openai.promptCacheTtl` | How long OpenAI keeps the shared tool-and-prompt prefix Mercury marks for its prompt cache, on an API key with GPT-5.6 or later at OpenAI's own address: `30m` by default, or `12h`. OpenAI bills tokens written for 12 hours at 2.5 times the model's input rate, where a 30-minute write is 1.25 times. Earlier models and a ChatGPT sign-in are sent no such field; `/caching` shows which of these a session sends ([ENGINES.md](ENGINES.md#the-openai-prompt-cache)). |

Custom patience uses `patience.streamIdleSeconds`,
`patience.quietStreamIdleSeconds`, `patience.fallbackCeilingSeconds` and
`patience.recoveryBudgetMinutes`. Normal values are 360 seconds for an idle
stream whose keep-alives are visible, 900 for a silent stream, 900 for the
non-streamed fallback and 20 minutes for recovery. Patient doubles those
values. A custom object inherits normal values for omitted fields; a recovery
budget of zero means no budget. After the first failure of a reply, Mercury
keeps trying across retries, fallbacks and continuations for up to the recovery
budget (time spent streaming before the first failure is not charged against
it). `MERCURY_STREAM_IDLE_TIMEOUT_MS`,
`MERCURY_API_TIMEOUT_MS` and `MERCURY_RECOVERY_BUDGET_MINUTES` take precedence.
These limits govern connection silence and recovery only.

## The local server

The values under `local.server` stage changes to Ollama's launch configuration.
They do not alter a running server until you confirm the review and restart in
`/config`.

| Key | What it sets |
| --- | --- |
| `local.server.maxLoadedModels` | Models kept loaded, 1–64. |
| `local.server.parallelSlots` | Concurrent requests per loaded model, 1–64. |
| `local.server.keepAlive` | A duration such as `30m`; `-1` keeps a model loaded, `0` unloads it at once. |
| `local.server.contextLength` | The window used when a request names none, 512–10485760 tokens. |

[LOCAL-SETUP.md](LOCAL-SETUP.md) covers choosing and starting a local model;
[ENGINES.md](ENGINES.md) covers window sizing and server memory checks.
