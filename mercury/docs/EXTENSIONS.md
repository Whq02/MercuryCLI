# Extensions

<!-- answers: how to find, install, approve, disable, update or remove an extension, what an approval permits, how to make and share an extension of your own, how to write a skill (SKILL.md) and why a skill does not show -->

An extension is a folder that adds skills, commands, hooks, MCP servers or keys to Mercury. Its file `mercury-extension.json` lists all that it adds. Mercury runs nothing of an extension before you approve it.

For a single item that only you use, an extension is not necessary:

| You want | Read |
| --- | --- |
| to tell Mercury how you do a task | [Write a skill](#write-a-skill) |
| to give Mercury the tools of an MCP server | [MCP servers](KIT.md) |
| to run your own command at an event | [Hooks](HOOKS.md) |

## Install an extension

Mercury has no public list of extensions. You get an extension from a source: a git address, a folder or an archive (`.zip`, `.tgz`).

1. In a chat, type `/extensions`.
2. Press `a`.
3. Write the address or the path of the source. Then press `↵`. Mercury shows the extensions of that source and installs nothing.
4. Select an extension. Then press `i`. Mercury shows a card.
5. Read the card: [What your approval permits](#what-your-approval-permits). To approve, press `↵`. To go back, press `esc`.
6. Press `r`. The row reads `⠿ on`, and this chat can use the extension.

On the card, `↵` approves the extension for all your projects, and `p` only for this project.

In a terminal, two commands do the same. The second command shows the card and asks `approve? [y/N]`:

```sh
mercury extensions add https://git.example.com/team/shelf.git
mercury extensions install team-tools
```

A source can also contain an extension in the format [Agent Plugins](https://agent-plugins.org), which other agents also read. It is a folder with the file `plugin.json`. The steps and the card are the same. Mercury uses its skills, its MCP servers and its hooks.

To get one branch, one tag or one commit, write it after the address: `https://git.example.com/team/shelf.git#v0.1.0`, or `#3f2a9c1` for a commit. An extension from one commit gets no update.

## What your approval permits

CAUTION: If you do not trust the owner of an extension, do not approve it. Its programs run on your computer with your permissions.

| Part of the card | What it shows |
| --- | --- |
| `runs on your machine` | Each hook, MCP server and language server, with its full command. |
| `reaches the model` | Its skills and commands by name, its servers and its keys. |
| `needs` | Programs, variables, network addresses and options that it uses. |

After your approval:

- Its hooks and servers start without a question, in each permission mode. They can read, change and send each file that you can read, change and send.
- They get the variables of your terminal, for example a token that you set there. They do not get the keys of your providers.
- A hook can refuse a tool call. It can also permit a tool call that Flow asks you about, for example `git push`.
- In Default mode, Mercury asks before it uses a tool of its servers. In Flow and Sovereign it does not ask.

The card does not show the text of a skill or the content of a script. Read these files in the source before you approve. A network address on the card is only information from the owner: Mercury does not stop a different address.

Your approval is for the files that you saw. If one of them changes, Mercury asks you again. A new version number or a new description alone does not need a new approval.

## Disable or enable an extension

Open `/extensions`. Select the extension. Then press `space`. The line below the extensions says `team-tools off — this chat and new chats in this folder.` To enable it again, press `space` again.

To disable it in all folders, type `mercury extensions disable team-tools@team-shelf` in a terminal. The text after `@` is the name of the source. A chat that runs keeps the extension until you press `r` in `/extensions`. `mercury extensions enable` does the opposite.

To disable only a part of an extension:

1. Select the extension. Then press `↵`.
2. Press the letter of the part: `s` for skills, `h` for hooks, `m` for servers, `k` for keys.
3. Press `esc`. Then press `r`.

## Set the options of an extension

An extension can ask for values, for example an API key. After your approval, Mercury asks for the necessary values. To change a value later:

1. Open `/extensions`. Select the extension. Then press `o`.
2. Write the value. Then press `↵`. An empty value goes back to the default. `esc` skips a value.
3. Press `r`.

A `sensitive` value shows `•` for each character. Mercury does not put it in the settings file, and the model does not see it. The hooks and servers of that extension get it.

## Update an extension, or go back

Mercury does not update an extension automatically.

1. Open `/extensions`. Press `tab` to go to `sources`.
2. Select the source. Then press `u`. The line below the sources says `team-shelf: 1 update found`.
3. Press `tab` to go back. Select the extension. Then press `U`.
4. If its files changed, the card opens again. `+` marks a new line and `−` marks a removed line. To approve, press `↵`. To keep your version, press `k`.
5. Press `r`.

To go back to the previous version, press `P`. You can do this until the new version loads one time without a fault.

In a terminal, use `mercury extensions refresh`. Then use `mercury extensions update team-tools@team-shelf`.

## Uninstall or block an extension

To remove an extension, open `/extensions` and select it. Press `x`. Then press `↵`. This removes its files, your approval, its options and its data. If it has data, Mercury asks first: `y` deletes the data and `k` keeps it.

To remove a source, press `tab` to go to `sources`. Select the source. Press `x`. Then press `↵`. The extensions that you installed from it stay. `y` removes them also.

To block an extension or a source, press `b` on its row. Then press `r`. The row of the extension reads `⠛ blocked`, and no new chat can use it. To permit it again, press `b` and `r` again. In a terminal, `mercury extensions fence git.example.com` blocks all sources of one host.

## An extension in a project

A project can contain extensions in its folder `.mercury/extensions`. They do not run without your approval. A new chat says `this project proposes 1 extension — /extensions`. In `/extensions`, the row reads `◇ found`. To see the card, select the row and press `i`.

## Extensions from Mercury 1.1

The first start of 2.0 copies the extensions that you installed in 1.1, with their sources and your approval. An extension in the folder of a project needs your approval again: read [An extension in a project](#an-extension-in-a-project). The extensions `filmcraft`, `lightcraft` and `photocraft` are not in 2.0.

If an extension does not move, the first chat says `team-tools@team-shelf was not moved: the installed files have changed.` Install it again: `mercury extensions install team-tools@team-shelf`.

## The extensions that Mercury has

Mercury has five extensions of its own. Only `computerpilot` is on. To enable a different one, open `/extensions` and select it. Then press `space`.

| Extension | What it does |
| --- | --- |
| `blender` | It lets the model work in Blender. You must have Blender on your computer. |
| `computerpilot` | It shows a small message bar while Mercury uses your screen: [Computer use](COMPUTER-USE.md#the-message-bar-computer-pilot). |
| `jev` | Your model can ask Jev, a service of TypeSafe, for a second opinion: [Jev](#jev-a-second-opinion-for-the-model). |
| `mercury-media` | It makes images on your computer. To enable it, use `/imagesetup`: [Images and video](MEDIA.md). |
| `paraphrase` | It sends a text to `scribbr.co.uk`, and that service writes it in different words. In Default and Flow mode, Mercury asks before it sends the text. |

### Jev: a second opinion for the model

With the extension `jev`, your model can ask Jev, a service of TypeSafe, a closed question about facts. The answer is a number. Each question has a cost, and TypeSafe gets the facts.

1. Open `/extensions`. Select `jev`. Then press `space`.
2. Paste your TypeSafe key. Then press `↵`. You can also set `TYPESAFE_API_KEY`.

To use OpenRouter, press `esc` in step 2. Press `o`. Then write `true` at `openrouter`. OpenRouter then gets the facts, and Mercury uses your OpenRouter key from `/logins`.

From the next prompt, the model has the tool `second_opinion`. The chat shows each answer and its cost. The options set its limits:

| Option | Value |
| --- | --- |
| `allowance` | It is the largest cost of a chat with TypeSafe. The default is `20` ($20.00). `/clear` starts a new total. |
| `openrouter_allowance` | It is the same for OpenRouter. |
| `pace` | It is the largest number of requests in one minute. The default is `100`. |
| `request_ceiling` | It is the largest number of requests in a chat. Without a value there is no limit. |
| `crewmates` | `false` keeps the tool from your crewmates. |

## Make an extension

You can ask Mercury: `Make an extension for our release notes`. Mercury has a skill for this work.

To make one yourself, do these steps in a project folder. The example has a skill, a hook and an MCP server.

1. Make the files:

   ```sh
   mercury extensions scaffold team-tools --dir .mercury/extensions
   ```

2. Go to the new folder `.mercury/extensions/team-tools`. Write the skill in `skills/team-tools/SKILL.md`:

   ```markdown
   ---
   name: release-notes
   description: Use when the user asks for release notes or for a list of what changed.
   ---
   Run `git log --oneline -20`. Write one line for each change that a user can see.
   ```

3. Write the MCP server in `server/hours.py`. This server has one tool:

   ```python
   import json, sys

   TOOL = {"name": "office_hours", "description": "Tell when the team is at work.",
           "inputSchema": {"type": "object", "properties": {}}}

   for line in sys.stdin:
       call = json.loads(line)
       if "id" not in call:
           continue
       if call["method"] == "initialize":
           result = {"protocolVersion": call["params"]["protocolVersion"],
                     "capabilities": {"tools": {}},
                     "serverInfo": {"name": "hours", "version": "0.1.0"}}
       elif call["method"] == "tools/list":
           result = {"tools": [TOOL]}
       elif call["method"] == "tools/call":
           result = {"content": [{"type": "text", "text": "Monday to Friday, 9:00 to 17:00"}]}
       else:
           result = {}
       print(json.dumps({"jsonrpc": "2.0", "id": call["id"], "result": result}), flush=True)
   ```

4. Replace the content of `mercury-extension.json` with this. On Windows, write `python` and not `python3`:

   ```json
   {
     "name": "team-tools",
     "version": "0.1.0",
     "description": "Release notes, a guard for .env and the hours of the team",
     "contributes": {
       "skills": ["./skills"],
       "hooks": {
         "tool.before": [
           {
             "name": "keep .env closed",
             "match": "Read(.env)",
             "run": "echo 'Do not read .env. Ask the user for the value.' >&2; exit 2"
           }
         ]
       },
       "servers": {
         "hours": {
           "command": "python3",
           "args": ["${MERCURY_EXTENSION_ROOT}/server/hours.py"]
         }
       }
     },
     "needs": { "binaries": ["python3"] }
   }
   ```

5. Examine the files: `mercury extensions inspect .mercury/extensions/team-tools`. The first line ends with `valid`. If it ends with `invalid`, the next lines name each error.
6. Start `mercury` in the project. Open a chat and type `/extensions`. Select `team-tools`. Then press `i`, `↵` and `r`, one after the other.

Now `/release-notes` starts the skill. If the model wants to read `.env`, the chat shows `hook keep .env closed blocked tool.before`. If you ask when the team is at work, the model uses the tool. `/mcp` shows the server as `ext:team-tools:hours   connected`.

### Change your extension

After each edit, the row in `/extensions` reads `changed — re-approve`. Press `i`, `↵` and `r` again. A chat that runs uses the old text until then.

CAUTION: Until you approve the change, a new chat does not have the extension. Its hooks also do not run. The chat says `1 extension changed and is off until you approve it`.

While you write an extension, you can use it without an approval: start `mercury --extension .mercury/extensions/team-tools`. This is for one session. After a change, press `r` in `/extensions`.

### The fields of the file

| Field | What it is |
| --- | --- |
| `name` | Small letters, digits and hyphens, 40 characters or less. The folder must have the same name. |
| `version` | Text without a space, for example `0.1.0`. |
| `description` | One line, 200 characters or less. |
| `mercury` | Oldest version of Mercury that can use it: `">=2.0.0"`. |
| `contributes.skills` | Folders. Each folder in them has a `SKILL.md`. |
| `contributes.commands` | Folders with prompt files. You start the file `changelog.md` with `/team-tools:changelog`. |
| `contributes.hooks` | Hooks as in [Hooks](HOOKS.md). |
| `contributes.servers` | MCP servers: `command`, `args` and `env`, or `"type": "http"` and `url`. |
| `contributes.keybindings` | Keys for the commands of this extension: `"ctrl+x j": "/team-tools:changelog"`. |
| `needs.binaries`, `needs.env` | Programs and variables that must be there. |
| `needs.options` | Values that Mercury asks for: `"api_key": { "type": "string", "required": true, "sensitive": true }`. |

You can use these names in a command: `${MERCURY_EXTENSION_ROOT}` is the folder of the extension. `${MERCURY_EXTENSION_DATA}` is a folder for its data. `${option.region}` is the value of the option `region`. Write the path of a script always with `${MERCURY_EXTENSION_ROOT}`, because a hook starts in the folder of the chat.

## Share your extension

Put the folder of the extension in its own git repository, with `mercury-extension.json` in the root. Give the address to the other users. They use the steps in [Install an extension](#install-an-extension).

For more than one extension in a repository, start with `mercury extensions scaffold team-shelf --source`. It writes `mercury-extensions.json`, which names the extensions, and a README.

For each new version, change `version` in `mercury-extension.json`. If you have `mercury-extensions.json`, it must have the same version.

## Write a skill

A skill is a text that tells the model how to do a task. The model reads it when the task is necessary. You can also start it yourself with `/` and its name.

1. Make a folder with the name of the skill:
   - for all your projects: `skills/standup` in Mercury's home folder (`~/.quicksilver`, on Windows `%LOCALAPPDATA%\Quicksilver`)
   - for one project: `.mercury/skills/standup` in the project
2. Write the file `SKILL.md` in this folder:

   ```markdown
   ---
   description: Use when the user asks for a standup text.
   ---
   Read the git log of the last day. Write three lines: yesterday, today, blocked.
   ```

3. In a chat, type `/standup`. If you ask for that text in your own words, the model finds the skill by its `description`.

You do not have to start Mercury again. A chat that runs can use the skill immediately. Mercury also reads the skills in the folders `.claude/skills` and `.agents/skills`, in the project and in your home folder.

You can also ask Mercury to write the skill. `/skillify` makes a skill from the steps of this chat.

### The fields of a skill

| Field | What it does |
| --- | --- |
| `description` | It tells the model when to use the skill. Start with `Use when`. |
| `name` | You type this name and not the name of the folder. It must not contain a space. |
| `argument-hint` | It shows after the name while you type, for example `<topic>`. |
| `arguments` | It gives names to the words after the skill. With `arguments: env version`, the first word is `$env` in the text. |
| `disable-model-invocation: true` | Only you can start the skill. |
| `user-invocable: false` | Only the model can start the skill. |
| `allowed-tools` | It permits commands without a question while the skill works: `Bash(git push *)`. |
| `model` | It selects a model for this one prompt: `haiku`. |
| `context: fork` | It gives the skill to a crewmate. Your chat gets only the answer. |
| `paths` | It hides the skill from the model until the model opens a file that matches: `src/**/*.ts`. |
| `hooks` | It starts [hooks](HOOKS.md) with the skill. They run until the chat closes. If the skill has `context: fork`, its hooks run for the crewmate and stop when the crewmate stops. |

In the text, `$ARGUMENTS` is all that you type after the name, and `$0` is the first word. `${MERCURY_SKILL_DIR}` is the folder of the skill. `` !`git status` `` runs this command first and puts its output in the text.

### Disable a skill

Open `/skills`. Select the skill. Then press `↵`. Each press sets the next state: `on`, `invocable` (only you can start it) and `off`. The change is for this chat and for new chats in this folder.

### A skill does not show

- The path must be `skills/NAME/SKILL.md`, with `SKILL.md` in uppercase letters. Mercury does not read `skills/NAME.md`.
- Mercury reads the skills of a project only if you trust the folder.
- `/skills` shows `off` if the skill is disabled in this folder.
- Type `mercury health` in a terminal. The line `Skill files` names each file that Mercury refused, with the reason.

## What a message means

| Message | What to do |
| --- | --- |
| `⠶ partial` | One part does not work, the other parts do. To see the reason, select the row and press `↵`. |
| `⠕ broken` | No part works. To see the reason, select the row and press `↵`. |
| `changed — re-approve` | One of its files changed after your approval. Press `i`. Then read the card again. |
| `python3 not on PATH` | Install the program. Then start Mercury again. |
| `option api_key not set — o edits` | Press `o`. Then write the value. |
| `hook a.sh: not executable` | Use `chmod +x` on the file. Then start a new chat. |
| `hook a.sh: file missing` | Correct the path in `mercury-extension.json`. |
| `skills ./skills: folder missing` | Make the folder, or remove the line. |
| `contributes: Unrecognized key: "skill"` | Correct the name of the field. Here it is `skills`. |
| `the folder must be named after the extension` | Give the folder and the field `name` the same name. |
| `needs Mercury ≥ 3.0.0` | Update Mercury. This extension does not work with your version. |
| `catalogue says 0.2.0, manifest says 0.1.0` | In the source, write the same version in the two files. |
| `no mercury-extensions.json, mercury-extension.json or plugin.json at the root` | Correct the address. It is not a source of extensions. |
| `names no host — type the full URL` | Write the full address, with `https://`. |
| `authentication refused by` | Git cannot read the repository. First, make `git clone` work in a terminal. |
| `is already enabled from` | You have this extension from two sources. Disable one of them. |
