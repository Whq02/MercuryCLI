# Responses roads

## OpenAI (code map 2026-12-13)

- `src/models/roads/openai/openaiCallModel.ts` owns settlement, `src/models/roads/openai/openaiClient.ts` HTTP, `src/models/roads/openai/openaiWire.ts` typed items/SSE/faults, and `src/models/roads/openai/responsesBridge.ts` stateless request assembly and ordered replay.
- Keep `store: false` and replay captured reasoning, message and `function_call` items in recorded order (`previous_response_id` never replaces Mercury's stateless transcript, and foreign-provider thinking never replays as OpenAI reasoning). Preserve assistant phase, correlate `function_call_output` by `call_id`, and use flat function tool definitions.
- Check model-generation support before changing effort, reasoning mode, `configuration_update` or cache retention fields. Settle each tool call once from its done item (falling back to accumulated deltas if needed), keep unknown items observable, distinguish `completed` / `failed` / `incomplete` terminals (missing terminal = fault), and settle reported input/cached/output/reasoning usage once.
- `src/models/roads/openai/openaiUsageState.ts` and `src/models/roads/openai/openaiLimitState.ts` track subscription/header windows and refusals (distinct from org API billing).

### Tool lookup and replay

- `deferralWireFormFor` in `src/models/roads/deferralWire.ts` chooses `text-late` on the OpenAI road from GPT-5.4, including custom bases on that road. `deferredAtStart` in `src/tools/tool-search/prompt.ts` keeps every starting tool callable. Earlier GPT models use `text` and can defer starting tools too. A `compat/` endpoint is a different road.
- Send Mercury's `ToolSearch` as a function, not OpenAI's [hosted tool search](https://developers.openai.com/api/docs/guides/tools-tool-search) or `defer_loading`. `src/models/roads/toolEconomy.ts` holds later arrivals for lookup. After a match the next request includes the definition, changing the tools prefix and the `prompt_cache_key` derived in `src/models/roads/openai/call-model/prepareTurn.ts`.
- On resume, `extractDiscoveredToolNames` in `src/engine/messages/toolSearch.ts` can still recover tool names from recorded `tool_search_output`. `decodeOpenaiTurnRecord` in `src/models/roads/openai/responsesBridge.ts` leaves hosted search calls and outputs out of OpenAI replay. OpenRouter Responses can retain them.

### Prompt cache and billing

- [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) (read 2026-12-13): GPT-5.6 and later allow explicit breakpoints alongside the implicit one at the end of the latest eligible message. For a first-party API key on those models, `src/models/roads/openai/openaiSystemText.ts` puts the shared prompt in the first `developer` message. `src/models/roads/openai/responsesBridge.ts` marks its `input_text` with `prompt_cache_breakpoint: { mode: 'explicit' }`. From GPT-6.2, turn-specific `instructions` come after `input` and bill uncached.
- `routing.openai.promptCacheTtl: '12h'` adds `ttl: '12h'`; the default omits the TTL (30 minutes). Earlier models, subscriptions and gateways get neither a breakpoint nor `prompt_cache_retention`. `src/models/roads/openai/openaiHost.ts` treats loopback like the first-party host for these fields. On a pre-stream HTTP 400 naming `prompt_cache_breakpoint`, `src/models/roads/openai/openaiCacheBreakpoint.ts` disables it for that model until process exit. `src/models/roads/openai/openaiCallModel.ts` can retry once without it.
- Writes cost 1.25× input for 30 minutes and 2.5× for 12 hours. Reads cost 0.1×, or 0.05× on GPT-6.3 Astra, GPT-6.2 Astra, GPT-6.2 Sol, GPT-6.1 Sol and GPT-6.1 Terra. `parseUsage` in `src/models/roads/openai/openaiWire.ts` reads the 12-hour share of writes; `src/models/roads/openai/call-model/attemptSettle.ts` forwards it to `src/models/usage/modelCost.ts`.
- [Web search pricing](https://developers.openai.com/api/docs/pricing) (read 2026-12-13): $10 per 1,000 calls plus search content tokens at model rates. Mercury prices each counted search at $0.01 on every OpenAI account kind. `src/tools/engines/web-search/nativeSearchRequest.ts` sets the limit of eight built-in searches per WebSearch call. `src/models/roads/openai/call-model/prepareTurn.ts` sends it as `max_tool_calls` only for an API key.

## OpenRouter

- `src/models/roads/openrouter/openrouterCallModel.ts` selects Responses vs chat; `src/models/roads/openrouter/openrouterResponsesTransport.ts` owns stateless Responses and replay; `src/models/roads/openrouter/openrouterCache.ts` separates top-level Responses cache markers from chat block breakpoints. For GPT-6.3 Astra, mark the shared text with `prompt_cache_breakpoint` on both shapes, preserving the automatic breakpoint and leaving session details outside the explicit prefix ([OpenRouter caching](https://openrouter.ai/docs/guides/best-practices/prompt-caching), read 2026-12-13).
- Mixed-upstream recovery: a single matching encrypted-reasoning HTTP 400 retries once with only encrypted reasoning input items stripped, preserving text, calls, outputs and order; other 400s and a second 400 do not retry.
- `src/models/roads/openrouter/openrouterRoutingPolicy.ts` enforces Mercury's `require_parameters` / `data_collection`, fallback and ZDR preferences without crossing account families; `src/models/roads/openrouter/openrouterUsageState.ts` reads active-key budgets and limit sources.

## Other account variants

- **xAI:** `src/models/roads/xai/xaiCallModel.ts` routes subscription credentials to `src/models/roads/xai/xaiResponsesTransport.ts` and API keys to shared chat (subscription proxy/quota fields are CODE-owned, **UNRESOLVED** publicly).
- **OpenCode Zen:** `src/models/roads/zen/zenCallModel.ts` routes per `src/models/facts/pins/zenPins.ts` to `src/models/roads/zen/zenResponsesTransport.ts`; do not migrate legacy endpoints/headers from newer public docs without account verification.
- **Compat:** `src/models/roads/openaicompat/compatCallModel.ts` routes endpoints configured with the `responses` dialect to `src/models/roads/openaicompat/compatResponsesTransport.ts`.
