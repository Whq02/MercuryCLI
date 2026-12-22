# MCP servers

<!-- answers: how to give Mercury the tools of an MCP server: add, sign in, see its tools, enable, disable, remove; where mcp.json is, how a project shares a server, why a server does not connect, and what /mcp, /extensions and /skills change in a chat -->

An MCP server gives the model more tools, for example to read your issues or to search a database. It is a program on your computer or a service at an address.

To let a different agent use Mercury, read [Mercury as an MCP server](MCP-SERVER.md).

## Add an MCP server

The documentation of the server gives its address or its command. In a terminal, go to your project. Then use one of these commands:

```sh
mercury mcp add docs https://docs.example.com/mcp --transport http
mercury mcp add tracker -- npx tracker-server
```

You select the name, here `docs` and `tracker`. For an address, always write `--transport http`. An old server can need `--transport sse`. For a program, write its command after `--`.

If the documentation gives JSON, use `import`:

```sh
mercury mcp import tracker '{"command": "npx", "args": ["tracker-server"]}'
```

A chat that runs gets the new server automatically. `mercury mcp list` and `/mcp` show it with its state.

### Give the server a key

| The server wants | Add to the command |
| --- | --- |
| a variable | `-e TRACKER_KEY=...` before the `--` |
| a header | `--header "Authorization: Bearer ..."` |
| a sign-in in the browser | Nothing. Read [Sign in to a server](#sign-in-to-a-server). |

Mercury keeps this key as plain text in the file of the next table.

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

## Sign in to a server

1. Type `/mcp` and select the server that reads `needs sign-in`.
2. Press `↵`. The chat says `Signing in to docs (browser)`.
3. Sign in on the page that opens. Then `/mcp` shows `connected`.

If the page does not open, start Mercury on a computer that has a browser. You can also give the server a key in a header, if it has one.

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

No server of a project starts before you approve it. At the first start, Mercury asks `Trust this folder?`. Then it shows the servers, and you select the servers that can start.

If the file changes later, Mercury shows the change and asks again. Until you approve it, the old servers stay. In a terminal, `mercury trust` shows the change and `mercury trust --yes` approves it. `mercury mcp trust-reset` removes your approval.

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
| `references unresolved environment variable(s): TRACKER_KEY` | Set the variable. Then start Mercury again. |
| `already exists in the local config` | Use a different name, or remove the old server first. |

To try again, press `↵` on the row in `/mcp`, or type `/mcp reconnect tracker`.
