---
name: mcp-smithy
description: Use when building an MCP server for a Mercury session and proving its tool contract. Not for configuring an existing server.
argument-hint: "<purpose> [stdio|http] [python]"
---
# MCP smithy

## Tool design

- Build a few workflow-oriented tools rather than 1:1 REST wrappers. Define each tool's trigger, strict input schema, concise structured output, and failure modes.
- Namespace related tools clearly, bound or paginate large responses, and return actionable error messages that tell the caller how to recover.
- Check the installed MCP SDK version in the project before choosing imports or transports.

## Protocol and transports

- Match protocol era to the client: `2026-07-28`+ per-request metadata and `server/discover` vs legacy `<=2025-11-25` `initialize`. Prove the supported era, adding transport fallback only when dual-era support is needed (never on a modern version error alone), and keep legacy `initialize` where Mercury requires it.
- Local `stdio`: write logs to `stderr`, never `stdout`.
- Streamable HTTP: enforce auth and `Origin` validation; validate `Host` as hardening.
- Tool annotations never grant permissions; never return credentials in tool output.

## Contract proof

Test with the SDK client (`tools/list` + real calls), covering malformed input, handler failure, cancellation, and partial results as relevant. Validate `structuredContent` against `outputSchema`, separate `isError` from protocol or transport faults, and reserve raw framing probes for transport debugging.

If tools appear after a call, advertise `tools.listChanged`, send `notifications/tools/list_changed` when the list changes, and check that the client can list and call the new tool without reconnecting.

## Session registration (only when asked)

Register in the agreed scope:
- stdio: `mercury mcp add <name> --scope project -- <command> [args]`
- Streamable HTTP: `mercury mcp add <name> <url> --transport http --scope project`

After operator approval, inspect **tools** under the server in `/mcp` and verify one harmless call. To reconnect, use `/mcp reconnect <name>`. Report session integration separately from SDK tests and note any unsupported era.
