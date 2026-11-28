# Mercury ACP (Agent Client Protocol) integration

Mercury exposes its session machinery through the stable Agent Client
Protocol (v1) — SDK `@agentclientprotocol/sdk` 1.4.0 (Apache-2.0), stable
surface only. The exact supported profile is the capability matrix below.

## Entry point

```
mercury acp
mercury acp --login
```

stdout carries JSON-RPC 2.0, one message per line; diagnostics ride stderr.
`mercury acp --login` is the terminal sign-in: Mercury's sign-in screen
opens in the terminal, you pick a provider and finish there, and the
process exits 0 once a credential is stored (1 when the screen closes
without one, 2 without a terminal).
The server starts one `mercury runner` child per ACP session, from its own
build. It sends prompts through `queue/add`, reads `row` notifications and
puts the runner's permission asks to the editor. Each child is a real
Mercury session with its own transcript, resume and permission rules.
`session/load` resumes an existing Mercury session by reading its transcript: the conversation it already holds
crosses as session updates before the response (the protocol's replay rule),
and nothing re-runs — a reconnect never replays a prompt or re-runs a tool.
Closing an ACP session reaps only its own work.

## Client configuration example (Zed)

```json
{
  "agent_servers": {
    "Mercury": {
      "command": "mercury",
      "args": ["acp"]
    }
  }
}
```

Any ACP v1 client works the same way: launch the command, speak NDJSON
JSON-RPC over stdio. The VS Code extension in `integrations/vscode` is one
such client.

## With nobody present

A client that runs Mercury unattended needs no `authenticate` call: a
provider key in the environment Mercury is started with (`ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY` or another
provider's own variable) admits `session/new`. The model is the `model`
config option. A permission request carries an `allow_once` option; a
question the client cannot present as a form is answered as not answered and
the turn goes on. `session/prompt` answers when the turn ends.

## Capability matrix (as implemented)

| Surface | Status |
|---|---|
| initialize (v1 negotiation; `agentInfo` name + version; `mcpCapabilities` http + sse; `sessionCapabilities.list`) | yes |
| initialize `authMethods` | `terminal` (`args: ["--login"]`) when the client advertises `clientCapabilities.auth.terminal`; the Claude subscription sign-in as an `agent` method always; the device-code sign-ins (moonshot · huggingface · xai · meta · nous · orcarouter) as `agent` methods when the client advertises url elicitation |
| authenticate | the Claude method opens the browser and listens for the callback (the link also rides a request-scoped url elicitation when the client renders one); a device-code method sends the link and the code as a url elicitation and polls until the token lands or the editor declines; the terminal method is refused (the client runs the agent with `--login` instead) |
| session/new · session/load before any sign-in | `auth_required` (-32000) naming the method ids when no provider is signed in and no local model answers |
| session/new · session/list · session/load (resume with replay) · session/close | yes |
| session/new · session/load `mcpServers` (stdio · http · sse) | yes — carried into the session as its own MCP config; an unsupported shape is named on stderr |
| session/prompt (text · resource_link · embedded resource · image) | yes (content lands in the composer document — the one input vocabulary) |
| session/prompt stop reasons | end_turn · max_tokens · refusal (the model's own) · max_turn_requests · cancelled; a failed turn is a JSON-RPC error naming the cause |
| session/cancel (interrupt) | yes |
| session/update: agent_message_chunk · agent_thought_chunk | yes |
| session/update: tool_call (`kind` · `locations` · `diff` content for Edit/Write) · tool_call_update (status + bounded text output) | yes |
| session/update: plan (the task owner's rows, id-ordered) | yes |
| session/update: usage_update (context occupancy + window + cost) | yes |
| session/update: current_mode_update · config_option_update | yes |
| session/update on load: user_message_chunk · agent_message_chunk · agent_thought_chunk · tool_call · tool_call_update | yes (the transcript, in order) |
| session/request_permission (the runner's tool or network ask; the tool_call's diff content is the preview) | yes — Allow, Deny and Always Allow when rule suggestions are present |
| $/cancel_request | yes — a withdrawn runner ask withdraws the editor's permission request |
| elicitation/create · elicitation/complete | MCP questions reach editors that advertise elicitation; without it the question is answered cancel |
| session/set_mode | uses the session's advertised modes; a refused selection returns the runner's reason; Sovereign asks for consent |
| session/set_config_option (`permission-mode` selector, category `mode`) | yes |
| session/new · session/load `configOptions`: the `model` selector (category `model`) · session/set_config_option (`model`) | the models the session's own runner can run, as `/model` lists them, with the model it runs as `currentValue`; a server's first session answers once its runner has started, a later one at once from what the last runner said, and a `config_option_update` follows when its own runner says otherwise; setting it applies from the next request; a value the option does not list is refused (-32602) and changes nothing |
| _mercury/editor_context (client → agent notification: active file, selection, open files, diagnostics, workspace roots — rides the next prompt as an attached resource) | yes (extension notification) |
| _mercury/workbench (incl. the versioned attention + relationship wire) · _mercury/artifacts · _mercury/artifact · _mercury/crew · _mercury/run | yes (extension methods — the VS Code bridge's read surface) |
| fs/terminal client capabilities (`fs.readTextFile` · `fs.writeTextFile` · `terminal`) | read at `initialize` and passed to the runner; forwards `fs/read_text_file`, `fs/write_text_file`, and `terminal/create` · `output` · `wait_for_exit` · `kill` · `release` to editors that advertise them (otherwise Mercury executes locally) |
| available_commands_update (slash commands) | not implemented |

Conformance: `scripts/editor-bridge/prove-acp-server.ts` (deterministic fixture
model, zero paid calls) drives the server end to end;
`scripts/editor-bridge/prove-acp-tool-wire.ts` pins the pure wire shapes.
