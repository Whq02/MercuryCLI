---
name: provider-apis
description: Use when building or changing a Mercury model-provider road, its request shapes, streaming, tools, caching or usage reader, or reading what a compute host (Vast.ai, Modal) bills. Not for account sign-in, choosing a model in the UI or unrelated SDKs.
argument-hint: "[provider road or task]"
---
# Provider APIs

Sign-in and account choice belong to `/logins` and `/accounts`. Start from the symptom and its identity (account kind, endpoint, selected and served model), trace `src/models/roads/callModelRouter.ts` to the owner (provider labels alone never identify the wire), and read only the touched request, replay, transport or usage module.

## References (read only the one needed, relative to this skill's base)

- `references/models.md` — model ID classification, route pins, capabilities, effort or pricing.
- `references/anthropic-messages.md` — Anthropic Messages requests, signed thinking, caching or workspace keys.
- `references/openai-responses.md` — OpenAI, OpenRouter, xAI, Zen or compat Responses roads and encrypted replay.
- `references/chat-completions.md` — shared OpenAI-compatible chat transport, tool-fragment assembly or SSE settlement.
- `references/chat-native.md` — Moonshot/Kimi, DeepSeek, xAI chat, Meta, Z.AI, Gemini, Mistral, Qwen, MiniMax or Cohere.
- `references/chat-hosted.md` — OpenRouter chat, Hugging Face, Nous, OpenCode Zen, Together, Groq, Cerebras, Fireworks, Melious, OrcaRouter, Bedrock or Devin.
- `references/chat-local.md` — custom compat endpoints, built-in key hosts and sign-ins, Mercury's engine, vLLM, SGLang, llama.cpp, Ollama, LM Studio or rental billing.
- `references/compute-hosts.md` — what Vast.ai, Modal and an owned Linux machine are for `mercury cloud`, and what each bills and enforces.
- `references/proof-road.md` — loopback fixture isolation and the fixture map.
- `references/live-sources.md` — vendor API URLs, reading limits and the Anthropic client-contract clock.

## Invariants (code map 2026-12-13)

- Keep credential and endpoint bound across refresh. Classify routes via `src/models/roads/idSpaces.ts` and family pins; never send an unknown ID to first-party Anthropic or fall through to another provider on failure.
- The provider decides whether a request can run. A usage reading must not prevent sending. Retry/resume refreshes sign-in and usage before calling the provider; a served turn clears remembered refusals. Follow explicit `Retry-After` first; treat a refusal as a plan window only when the response body identifies that window.
- Every family must show a meter. Inspect management, billing and admin APIs before declaring one unavailable, keeping optional billing credentials separate from inference credentials. Unknown is never zero.
- Preserve selected effort, output capability and supported signed/encrypted replay without silent downgrade or thinking-time guards. Check `src/models/roads/deferralWire.ts` before changing tool lookup. On the OpenAI road from GPT-5.4, send the starting tools in full and use Mercury's `ToolSearch` only for later arrivals. Local models load core tools in full and defer the rest (`src/models/roads/localPromptProfile.ts`, `src/tools/tool-search/prompt.ts`). `src/models/roads/toolEconomy.ts` restores the recorded roster; `src/engine/attachments/toolSchemaDelta.ts` tracks changes to bound tools.
- `src/models/roads/toolCallGate.ts` answers malformed calls with an error tool result when ID/name are pairable, else a visible refusal note. Preserve tool/result pairing, replay order and the verbatim user turn (`src/engine/messages/apiPlan.ts`); never merge resume text into tool results.
- Require a terminal stream event, keeping partial output, fault and usage distinct (`src/models/roads/streamIdleBudget.ts`).
- Use one recovery budget per reply, starting at its first failure (`src/engine/requests/recoveryBudget.ts`). `src/models/roads/streamFaultPolicy.ts` owns each road's policy: a transient cut before headers retries on every road. After HTTP 200, Melious and Devin never resend a cut stream. On other roads a cut before visible text climbs the retry ladder (1 s to 5 min); keep and continue a reply cut after visible text (`src/engine/loop/turn/noToolReply.ts`, limits in `src/engine/loop/turn/judgements.ts`): stop after 8 continuations, 2 consecutive attempts without progress or an exhausted budget.
- Keep `allowH2: false` in `src/platform/network/proxy.ts` and `src/platform/network/mtls.ts`.

Reproduce on the base, then verify over a loopback fixture in a scratch home; a live model call needs the operator's explicit authorisation. Report observed outcomes and unverified limits.
