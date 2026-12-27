# MCP servers

<!-- answers: how to give Mercury the tools of an MCP server: add, sign in, see its tools, enable, disable, remove; where mcp.json is, how a project shares a server, how to use the servers of a .mcp.json file, why a server does not connect, and what /mcp, /extensions and /skills change in a chat -->

An MCP server gives the model more tools, for example to read your issues or to search a database. It is a program on your computer or a service at an address.

To let a different agent use Mercury, read [Mercury as an MCP server](MCP-SERVER.md).

## Add an MCP server

The documentation of the server gives its address or its command. In a terminal, go to your project. Then use one of these commands:

```sh
mercury mcp add docs https://docs.example.com/mcp
mercury mcp add tracker -- npx tracker-server
```

You select the name, here `docs` and `tracker`. For a program, write its command after `--`.

If the documentation has a command for a different tool, for example `claude mcp add` or `codex mcp add`, write `mercury` in place of the name of that tool.

If the documentation gives JSON, use `import`:

```sh
mercury mcp import tracker '{"command": "npx", "args": ["tracker-server"]}'
```

`import` also accepts the full file of a different tool. This line adds all its servers for all your projects:

```sh
mercury mcp import --scope user - < ~/.cursor/mcp.json
```

A chat that runs gets the new server automatically. `mercury mcp list` and `/mcp` show it with its state.

If the model does not call a server in the first 60 seconds of a chat, Mercury stops the program of that server. Its tools stay in the chat. The program starts again when the model uses one of them, and then it runs until the chat ends. Mercury does not stop a program that a different program can connect to, or that needed more than 2 seconds to start. It also does not stop a program that can ask you for a password, for example `op`, `ssh` or `sudo`.

A chat does not wait for the servers of an earlier chat. It starts with the tools that each server had then. In the background, Mercury starts the server or connects to its address, and compares its tools. If they are different, the model gets the new list. If you changed the files of a server, the chat waits for that server.

The prompts of a server are commands. Type `/` and a part of the name, for example `/github:review 42`. Each word is one argument. Put an argument of more than one word in quotation marks. The last argument gets all the other words.

### Give the server a key

| The server wants | Add to the command |
| --- | --- |
| a variable | `-e TRACKER_KEY=...` before the `--` |
| a header | `--header "Authorization: Bearer ..."` |
| a sign-in in the browser | Nothing. Read [Sign in to a server](#sign-in-to-a-server). |

Mercury keeps this key as plain text in the file of the next table.

A server keeps the variables that it started with. When you open the chat in a different terminal, the server starts again if `PATH`, `VIRTUAL_ENV` or `SSH_AUTH_SOCK` is different there. It also starts again if a variable that it names is different there. To name a variable, write `-e DATABASE_URL='${DATABASE_URL}'`.

### Select who gets the server

| Option | Who gets it | File |
| --- | --- | --- |
| `--scope local` | Only you, in this project. This is the default. | `.mercury.json` in Mercury's home folder |
| `--scope user` | Only you, in all your projects. | the same file |
| `--scope project` | Each user of the project. | `.mercury/mcp.json` in the project |

## See the servers and their tools

In a chat, type `/mcp`. Each row shows a server and its state. To see the tools of a server, select it and press `↵`. Then select `tools`. `↵` on a tool shows its parameters.

| State | What to do |
| --- | --- |
| `connected` | Nothing. The model can use its tools. |
| `needs sign-in` | Press `↵`. Your browser opens. |
| `failed: ...` | Select the row to read the full reason. `↵` tries again. |
| `off` | Press `↵`. Then select `enable`. |

The server `mercury` is a part of Mercury. You cannot disable it.

A server can mark a part of an answer for you, with `audience` set to `user`. The chat shows that part below the tool call. For a picture, it shows `[Image]`.

## Sign in to a server

1. Type `/mcp` and select the server that reads `needs sign-in`.
2. Press `↵`. The chat says `Signing in to docs (browser)`.
3. Sign in on the page that opens. Then `/mcp` shows `connected`.

If no page opens, ask in the chat: `Give me the address to sign in to docs`. Open this address in a browser on the same computer.

## Disable a server for a chat

Type `/mcp disable tracker`, or select `disable` in `/mcp`. The chat says `MCP server "tracker" disabled — this chat and new chats in this folder.` The other chats that run do not change. To get the server back, type `/mcp enable tracker`.

If the model is at work, the chat says `Queued — the dials apply when this turn ends.`

`/extensions` and `/skills` do the same for [extensions](EXTENSIONS.md) and [skills](EXTENSIONS.md#write-a-skill). Each change is for this chat and for new chats in this folder.

## Permit or refuse the tools of a server

In Flow and Sovereign mode, Mercury does not ask before the model uses a tool of an MCP server. In Default mode it asks. A rule changes that:

| Rule | Effect |
| --- | --- |
| `mcp__tracker` as an allow rule | Mercury does not ask before a tool of `tracker`. |
| `mcp__tracker__delete_issue` as a deny rule | The model cannot use this one tool. |

[Trust and permissions](TRUST.md#permit-ask-or-refuse-with-a-rule) tells how to add a rule.

## When a server asks you a question

A tool of a server can need a value, a choice or your approval while it works. Then a card shows the question with the name of the server. Give your answer as for a question of the agent. `esc` cancels the question.

- A server can ask you to open a web page. The card shows the full address, and Mercury opens it only if you select `Open the page`.
- If you do not answer in 10 minutes, Mercury cancels the question and the agent continues. The variable `MERCURY_MCP_CALL_IDLE_MINUTES` sets a different time.
- In `mercury run`, Mercury cancels the question immediately.

## Share a server with a project

With `--scope project`, Mercury writes the server in `.mercury/mcp.json`. Add this file to the repository. Do not write a key in it. Write the name of a variable, and each user sets that variable:

```json
{
  "mcpServers": {
    "tracker": {
      "command": "npx",
      "args": ["tracker-server"],
      "env": { "TRACKER_KEY": "${TRACKER_KEY}" }
    }
  }
}
```

No server of a project starts before you approve it. At the first start, Mercury asks `Trust this folder?`. Then it shows the servers, and you select the servers that can start. The card shows the command or the address of each server. It also shows each variable of your terminal that the file names. If a variable of the file can change which program runs, for example `PATH`, the card shows it with its value.

Your choice applies to the full repository and its worktrees. A file of the project cannot make this choice for you.

The program of a server gets the variables of your terminal. In a chat, it gets the key of a model provider or of a cloud account only if the file names it, for example `OPENAI_API_KEY`.

If the file changes later, Mercury shows the change and asks again. Until you approve it, the old servers stay. In a terminal, `mercury trust` shows the change and `mercury trust --yes` approves it. `mercury mcp trust-reset` removes your approval.

## Use the servers of a `.mcp.json` file

A project can have the file `.mcp.json` or `.claude/.mcp.json` for other tools. `/mcp` shows the servers of these files with the state `off`. Mercury does not start them, and it does not ask you about them.

To use one, select it in `/mcp`. Its command or its address then shows below the rows. Press `↵`. Then select `enable`. The server starts, and it also starts in each new chat of this project. If the file changes the command or the address later, the server is `off` again.

The model gets the names of the servers that are `off`. It can tell you when a task needs one of them. If you added the same server before, `/mcp` shows only that one.

## Remove a server

Type `mercury mcp remove tracker`. If the name is in two places, Mercury shows the two commands, for example `mercury mcp remove tracker -s user`.

## A server does not connect

| Message | What to do |
| --- | --- |
| `command not found: tracker-server` | Install the program, or write its full path. |
| `command not found: https://...` | Remove the server. Then add it again with `--transport http`. |
| `server stderr: ...` | Read the text: it is the last message of the program before it stopped. |
| `connection refused` | Start the server. There is no service at this address now. |
| `needs authentication` | Sign in with `/mcp`, or add a header with a key. |
| `the server answered the probe with HTTP 500` | Try again later. The service has a fault. |
| `references unresolved environment variable(s): TRACKER_KEY` | Set the variable in the terminal. Then open the chat again from this terminal. |
| `already exists in the local config` | Use a different name, or remove the old server first. |

If a server stops during a chat, its tools stay in the chat. Mercury starts the server again when the model uses one of them.

If the connection to a server at an address stops while a tool works, Mercury connects again and gets the result. The tool does not start a second time. The server must support this (`Last-Event-ID`). If it does not, the agent reads that the result is not known.

If a server does not connect, Mercury tries again while the model works: after 30 seconds, then after longer times. To try at once, press `↵` on the row in `/mcp`, or type `/mcp reconnect tracker`.

If a server did not connect the last time, a new chat waits for it for 2 seconds at most. If the server connects later, the model gets its tools then. `mercury run` waits until the server connects or its time ends.
