# Anthropic Messages

## Owners and account identity (code map 2026-12-13)

- `src/models/roads/anthropic/streamCore.ts` builds and consumes Messages; `src/models/roads/anthropic/anthropicClientFactory.ts` constructs `src/models/roads/anthropic/anthropicClient.ts`.
- `src/models/roads/anthropic/anthropicLogin.ts` and `src/models/sign-in/credentials/auth.ts` separate subscription OAuth and pasted API keys. For organization-scoped keys, keep `anthropic-workspace-id` bound to the key across Messages, token counting and catalogue reads. The credential module and client factory set the header; `src/models/roads/anthropic/anthropicWorkspace.ts` recognises a request for a workspace (exact account-admission and subscription betas remain **UNRESOLVED** publicly).
- `src/models/roads/slotSwitch.ts` retargets subsequent requests only; constructed clients snapshot subscription auth, and `src/engine/requests/withRetry.ts` re-resolves after a racing 401. Never retarget an in-flight request.
- `src/models/roads/anthropic/requestParams.ts` owns extras, effort, model betas and cache TTL; `src/models/roads/anthropic/cacheAndUsage.ts` owns cache breakpoints and usage folds.

## Replay and settlement

- `src/models/roads/anthropic/messageParams.ts` maps block arrays; `src/models/roads/anthropic/thinkingBinding.ts`, `src/models/roads/anthropic/thinkingDisplay.ts`, `src/models/roads/anthropic/boundPrefixRecord.ts` and `src/models/roads/anthropic/prefixLedger.ts` own signed/redacted thinking and prefix binding; `src/models/roads/anthropic/prefixMessages.ts` digests each message for the prefix record and reuses the digest of an unchanged single tool result (**CODE inspected 2026-12-14**). Never serialize signed thinking blocks to plain text. Pair tool results by `tool_use_id`.
- Thinking mode (`adaptive`, `between_tools`, budgeted, disabled), display and `output_config` effort depend on model capabilities; never apply a toggle model's non-thinking setting to an always-thinking model.
- `src/models/roads/anthropic/stream-core/streamEvents.ts` folds indexed content blocks. Settle cumulative `message_delta` usage (never sum deltas) and require `message_stop`; in-stream errors can follow content. Request deadlines classify in `src/models/roads/anthropic/stream-core/passRetries.ts` and `src/engine/requests/reconnectLadder.ts`, distinct from connection timeouts.
- Keep cache read, cache write (by TTL) and uncached input separate. For mixed TTLs, place 1-hour entries before 5-minute entries. Check automatic markers and grouped tool runs before moving breakpoints ([prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching), read 2026-12-13).
- `src/models/roads/anthropic/anthropicUsageState.ts` and `src/models/roads/anthropic/anthropicLimits.ts` track subscription windows (distinct from org API billing). For client-contract updates, see `live-sources.md`.
