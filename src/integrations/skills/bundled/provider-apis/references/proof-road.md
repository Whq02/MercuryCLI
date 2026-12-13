# Provider proof road

Reproduce the defect on the base and verify the fix with the existing fixture nearest the changed owner.

## Isolation

Set a fresh scratch `MERCURY_CONFIG_DIR` and `TMPDIR`, unset `MERCURY_HOME`, use `MERCURY_CREDENTIAL_STORE=file` with dummy keys and `MERCURY_LOCAL_PROBE_TARGETS=none`, and point every exercised provider base URL to loopback before importing dispatch. Build `dist/mercury.mjs` first when driving the bundle; never touch operator homes, credentials or daemons.

## Fixture map (code map 2026-12-13)

| Changed behavior | Owner to inspect |
|---|---|
| Messages requests, auth recovery, stream cuts | `scripts/lib/fixtureApi.ts`, `scripts/api/authRetryFixture.ts`, `scripts/api/streamCutFixture.mjs` |
| OpenAI starting tools, late lookup, replay and prompt cache TTL | `scripts/provider-compat/prove-openai-cache-ttl.ts` |
| HTTP/1.1 dispatcher | `scripts/api/prove-slow-node-transport-lane.ts` |
| xAI account fixtures | `scripts/providers/lib/xai-auth-fixture.ts`, `scripts/providers/lib/xai-usage-fixture.ts` |
| Context overflow | `scripts/compact/overflowFixture.ts` |

On OpenAI, compare GPT-5.2 and GPT-5.4 on either side of the lookup boundary. Inspect the first request, then one after a new tool is announced and selected. Check OpenRouter separately. Assert identity, endpoint, effort, tool/result pairing and replay order without secrets. For refusal/retry changes, test served recovery after refusal and explicit `Retry-After` separately from plan-window bodies; cover cancellation, partial output and terminal faults where affected.
