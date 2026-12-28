# Compatibility: files of other tools, and what moves from 1.1

<!-- answers: does Mercury read my CLAUDE.md, AGENTS.md, Cursor or Copilot rules, does it use my .claude folder, skills and .mcp.json, how to stop that, and what comes over from Mercury 1.1 and what does not. -->

Mercury reads the instruction files and the skills that many other tools use, and the MCP servers of a project. It does not read their settings. The second part of this page lists what moves from Mercury 1.1.

## Does Mercury read my CLAUDE.md or AGENTS.md?

Yes, if the project has no `MERCURY.md`. You do not have to do anything. If the project has a `MERCURY.md`, Mercury reads only that file and the files that it includes.

| Tool | Files that Mercury reads in a project |
| --- | --- |
| Codex, OpenCode | `AGENTS.md`, `.agents/AGENTS.md`, `.agents/rules/` |
| Claude Code | `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/` |
| Gemini CLI | `GEMINI.md`, `.gemini/GEMINI.md` |
| GitHub Copilot | `.github/copilot-instructions.md`, `.github/instructions/` |
| Cursor | `.cursor/rules/`, `.cursorrules` |
| Windsurf | `.windsurf/rules/`, `.windsurfrules` |
| Cline | `.clinerules` |

- If a project has more than one of these files, Mercury reads all of them.
- A rule with `globs`, `paths` or `applyTo` applies when the agent opens a file that agrees with it.
- If a rule has a description and names no files, the model gets the description. It can then read the rule.
- Mercury does not apply a rule that you must start yourself, for example `trigger: manual` in Windsurf. Write `@` and the path of the rule in your prompt.
- In a chat, Mercury reads these files only after you trust the folder. `mercury run` also reads them in a folder that you did not trust. See [Automation](AUTOMATION.md#a-folder-that-you-did-not-trust).

`/memory files` lists each file that Mercury found and tells when it loads.

Mercury does not read your personal files of other tools, for example `~/.claude/CLAUDE.md`. To use one, write the line `@~/.claude/CLAUDE.md` in your own `~/.quicksilver/MERCURY.md`.

## Use a MERCURY.md and keep the other files

In `MERCURY.md`, write one line for each file or folder that must stay in use:

```markdown
@CLAUDE.md
@.cursor/rules
```

`/orient` writes these lines when it makes a `MERCURY.md` for you. See [Settings](SETTINGS.md#give-the-agent-instructions-mercurymd).

## Stop Mercury from reading a file

To read no files of other tools, set the row `Instruction profile` of `/config` to `native`. This applies to the project that you are in. For all projects, write this in `~/.quicksilver/settings.json`:

```json
{ "briefs": { "profile": "native" } }
```

To leave out one file, write its full path in `briefs.exclude`:

```json
{ "briefs": { "exclude": ["/home/ana/shop/CLAUDE.md"] } }
```

## Skills

Mercury reads skills from three folders, in the project and in your home folder: `.claude/skills`, `.agents/skills` and its own. Its own folder is `.mercury/skills` in a project and `~/.quicksilver/skills` for you. If two skills of a project have the same name, Mercury uses the one in `.mercury/skills`.

Mercury does not read `.codex/skills` or `.cursor/skills`. Copy those skills to `.agents/skills`.

## MCP servers

`/mcp` shows the servers of the files `.mcp.json` and `.claude/.mcp.json` of a project with the state `off`. No server starts before you select `enable` there. See [MCP servers](KIT.md#use-the-servers-of-a-mcpjson-file).

## Files that Mercury does not use

| File | What to do |
| --- | --- |
| The MCP servers in `~/.claude.json` | Run `mercury mcp import - < ~/.claude.json`. They are then only for you, in this project. With `--scope user` they are for all your projects. With `--scope project` they go into `.mercury/mcp.json`, for all users of the project. |
| Permissions in `.claude/settings.json` | Write the rules in Mercury. See [Trust and permissions](TRUST.md#permit-ask-or-refuse-with-a-rule). |
| Hooks in `.claude/settings.json` | Write them in Mercury. The events have different names. See [Hooks](HOOKS.md). |
| `.claude/commands`, `.claude/agents` | Make a skill of each one that you need. |

CAUTION: Write each deny rule of `.claude/settings.json` in Mercury also. Mercury does not use the rules in that file.

## What moves from Mercury 1.1

[Install](INSTALL.md#move-from-mercury-11-to-20) tells how to move. The first start of 2.0 copies these from `~/.mercury` to its own folder:

- your settings, with your permission rules and hooks, and the folders that you trust
- your sign-ins and keys
- your chats and the memory of your projects
- your earlier prompts, for `↑` and `ctrl+r`
- your `MERCURY.md`, your own rule files in `rules`, your skills and your key bindings
- your MCP servers, and your extensions. Mercury asks for your approval of each extension again.
- your selections for wards, Sovereign mode and computer use at the startup of 1.1
- your phone connections
- each profile, for example `mercury2`, with its own settings, sign-ins and chats. A profile moves when you start it in 2.0 for the first time.

The folder of a project does not change: 1.1 and 2.0 both use its `MERCURY.md` and its `.mercury` folder. The folder `~/.mercury` also stays as it is. If you start a chat in 2.0, version 1.1 does not see it.

## What does not move from Mercury 1.1

| What | What to do |
| --- | --- |
| Schedules | Make them again with `/schedule`. A schedule of 1.1 does not run in 2.0, and Mercury does not tell you. |
| The permission modes `Implement` and `Apollo` | Mercury 2.0 starts in Flow in their place, and Flow also runs commands without a question. If Mercury must ask before each command, set the row `Default permission mode` of `/config` to `Default`. See [Trust and permissions](TRUST.md#select-when-mercury-asks). |
| Agent definitions | They are not in 2.0. Tell a [crewmate](CREW.md) in your prompt what to do. |

If you started 2.0 before and used it, the first start does not write over your 2.0 settings.
