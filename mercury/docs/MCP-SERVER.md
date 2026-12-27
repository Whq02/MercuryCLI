# Mercury as an MCP server

<!-- answers: how a different agent or bot (Codex, ChatGPT, an MCP client) reaches Mercury: mercury mcp-server over stdio or HTTP, send a report to a chat, start and read Mercury sessions, tokens, OAuth and what a client can do. -->

`mercury mcp-server` lets an outside agent reach one of your projects through MCP. A client can send a report to a chat, list the sessions that it can reach, and search the project memory. If you permit it, it can also start its own Mercury sessions.

A client has no authority. Mercury gives its words to the model as an outside report. The client cannot approve a permission question, run a slash command, or start work in your chat.

In this page, Mercury is the server. To use a different MCP server in Mercury, see [MCP servers, extensions and skills](KIT.md).

## Add Mercury to a client on this computer

1. Trust the project folder: start `mercury` in it one time and answer `Trust this folder?`.
2. Write a file for the clients, outside the project, for example `~/.config/mercury-mcp.json`:

   ```json
   {
     "clients": [
       { "name": "review-bot", "token": "<random text, 32 characters or more>", "run": true, "send": ["lead"] },
       { "name": "status-bot", "token": "<different random text>", "run": false, "send": [] }
     ]
   }
   ```

   `openssl rand -hex 32` prints a token. On macOS and Linux, make the file private: `chmod 600 ~/.config/mercury-mcp.json`.
3. In the client, add this command as an MCP server. The client must start it in the project folder.

   ```sh
   mercury mcp-server --token-file ~/.config/mercury-mcp.json --client review-bot --lead <session id>
   ```

For a client that has an `mcpServers` file:

```json
{ "mcpServers": { "mercury": { "command": "mercury", "args": ["mcp-server", "--token-file", "/home/me/.config/mercury-mcp.json", "--client", "review-bot", "--lead", "<session id>"] } } }
```

For Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.mercury]
command = "mercury"
args = ["mcp-server", "--token-file", "/home/me/.config/mercury-mcp.json", "--client", "review-bot", "--lead", "<session id>"]
cwd = "/home/me/repo"
```

The client starts the server and stops it. After a change of the clients file, start the server again.

## Choose what a client can do

| Field | Effect |
| --- | --- |
| `name` | Identifies each report and each session of the client. |
| `token` | Secret that a client on HTTP must send. Each client has its own. |
| `run` | With `true`, the client can start sessions. They use your sign-in and your quota. If absent, `false`. |
| `send` | Session identifiers that the client can send reports to. If absent, none. |

`"lead"` in `send` means the session that you name with `--lead`. `mercury sessions list` prints the identifiers. If you do not need reports to a chat, leave out `send` and `--lead`.

A server without `--token-file` still answers, but its client can start no session and send no report.

`--max-mode` sets the permission mode of the sessions that clients start. If absent, it is Flow. Mercury refuses each permission question in these sessions. `--model` and `--effort` set the model.

## What the client sees

These are the first messages of a client and the answers of the server:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}
{"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":true},"resources":{"listChanged":true}},"serverInfo":{"name":"mercury","title":"Mercury CLI","version":"2.0.0","websiteUrl":"https://mercury-cli.ai"}},"jsonrpc":"2.0","id":1}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"mercury_sessions","arguments":{}}}
{"result":{"content":[{"type":"text","text":"{\"sessions\":[]}"}],"structuredContent":{"sessions":[]}},"jsonrpc":"2.0","id":2}
```

`tools/list` gives five tools:

| Tool | Arguments | What it does |
| --- | --- | --- |
| `mercury_send` | `session_id`, `sender`, `message`, `message_id` | Puts a report in a chat that is open. `sender` must be the name of the client. If you send the same `message_id` again, the chat gets the report only once. |
| `mercury_run` | `prompt`, `title`, `session_id`, `model`, `mode` | Gives a report to a new session of the client, or to an earlier one with `session_id`. Returns the [rows](AUTOMATION.md#read-a-run-while-it-works) of the turn. |
| `mercury_session_rows` | `session_id`, `limit`, `before` | Returns the last rows of a session that this server runs. |
| `mercury_sessions` | none | Lists the saved sessions that the client can reach. |
| `mercury_recall` | `query`, `limit` | Searches the [project memory](MNEME.md). |

A report starts no turn. The model reads it together with your next prompt. In the chat, it is a `notice` row. Press `ctrl+o` to read it. If the chat is at rest, the report wakes it.

A session that a client made has the name of the client in `mercury sessions list`, for example `review-bot: Build report`.

The client can also read resources, for example `mercury://file/README.md`, `mercury://git/status` and `mercury://transcript/session/<id>`. Files must be in the project.

## Serve clients over HTTP

```sh
mercury mcp-server --transport http --token-file ~/.config/mercury-mcp.json --lead <session id>
```

Run this in the project folder. The server prints its address, `http://127.0.0.1:8787/mcp`. All clients of the file can use it. `--port` changes the port. Each request must have the header `Authorization: Bearer <token of the client>`. Without it, the answer is 401.

If you start it without `--token-file`, the server prints a new token at each start: `Bearer token: ...`. That client can start no session and send no report.

A bot on the internet needs a tunnel: a program that gives your computer an HTTPS address. Keep the server on `127.0.0.1`. Give the address of the tunnel with `--origin`:

```sh
mercury mcp-server --transport http --token-file ~/.config/mercury-mcp.json --lead <session id> --origin https://your-tunnel.example
```

The bot then uses `https://your-tunnel.example/mcp`. The server refuses requests for a different host: `Host not allowed`.

## A client that signs in with OAuth, for example ChatGPT

ChatGPT cannot send a token of its own, so it signs in with OAuth. Give that client an `oauth` entry and no `token`:

```json
{
  "name": "chatgpt",
  "oauth": {
    "client_id": "chatgpt",
    "client_secret": "<random text, 32 characters or more>",
    "redirect_uris": ["https://chatgpt.com/connector_platform_oauth_redirect"]
  },
  "send": ["lead"]
}
```

1. Start the HTTP server with `--origin` and `--lead`.
2. In the client, add an MCP server with the address `https://your-tunnel.example/mcp`. Select OAuth. Then enter the client identifier and the secret.
3. If the client shows a different redirect address, write that one in `redirect_uris`. Then start the server again.
4. The sign-in page asks for a code. The terminal of the server prints it: `Approve chatgpt with code 284897 within 10 minutes`. Write that code on the page. After three incorrect codes, connect again from the client.

The client stays connected when you start the server again. To end its connection, remove its `oauth` entry and start the server again. Mercury keeps no token as text, only a checksum, in `mcp-server/oauth-grants.json` in its home folder.

## When it does not work

| Message | What to do |
| --- | --- |
| `Trust this folder in Mercury before starting mcp-server` | Start `mercury` in the folder and trust it. |
| `--token-file must be a private file (chmod 600)` | Run `chmod 600` on the file. |
| `Keep --token-file outside the project served by MCP` | Move the file out of the project. |
| `Choose a client from --token-file with --client` | Add `--client` with a name from the file. |
| `The lead session must be named at server startup` | Add `--lead` with a session identifier, or remove `"lead"` from the file. |
| `Session ... is not live` | Open that chat. A report cannot go to a closed chat. |
| `The session is not live.` | `mercury_session_rows` reads only sessions that this server runs. Read the transcript resource. |
| `Permission denied: this client may not run sessions` | Set `"run": true` for that client. |
| `Permission denied: the requested mode exceeds the server’s --max-mode` | Leave out `mode`, or start the server with that `--max-mode`. |
| `listen EADDRINUSE: address already in use` | Choose a different `--port`. |
