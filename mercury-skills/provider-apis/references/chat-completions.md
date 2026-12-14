# Chat and native runtime index

Open only the target family map (paths relative to `src/models/roads/` unless prefixed with `src/`):

- [Native providers](chat-native.md): Moonshot/Kimi, DeepSeek, xAI, Meta, Z.AI, Gemini, Mistral, Qwen, MiniMax, Cohere.
- [Hosted providers](chat-hosted.md): OpenRouter, Hugging Face, Nous, OpenCode Zen, Together, Groq, Cerebras, Fireworks, Melious, OrcaRouter, Bedrock, Devin.
- [Local and rented engines](chat-local.md): custom compat endpoints, built-in key hosts and sign-ins, Mercury's engine, Ollama, LM Studio, vLLM, SGLang, llama.cpp, host billing.

## Shared runtime (code map 2026-12-13)

- `openaicompat/compatChatCallModel.ts` integrates shared chat; `openaicompat/compatChatClient.ts` owns HTTP/SSE, `CompatStreamEvent` and `CompatFault`; `openaicompat/compatWire.ts` and `openaicompat/compatEffort.ts` own family extras. Preserve role-labelled messages, nested `function` tools and `tool_call_id` pairing (`zai/zaiCodec.ts` and `gemini/geminiCodec.ts` own their native codecs).
- Use `sseDecoder.ts` and `chatToolCallSlots.ts` to assemble events and index-keyed tool fragments once, preserve raw finish reasons without fabricating truncation, classify post-200 error envelopes, and keep `streamIdleBudget.ts` wait notices distinct from deltas and terminal faults.
- `providerUsage.ts` combines credential+endpoint account observations with session spend, keeping optional management credentials separate from inference keys.
- **Cache identity:** `mintCacheDomainKey` in `src/platform/cache-clock/cacheDomain.ts` hashes provider scope, served model, starting directory, contract and tool digests, and optional profile. A shell `cd` does not change it. `openaicompat/chat-call-model/prepare.ts` supplies that domain as `prompt_cache_key` for compat and OpenRouter chat.
- **Conversation affinity:** `mintConversationCacheKey` supplies `session_id` (OpenRouter), `prompt_cache_key` (Moonshot, xAI, Together, OrcaRouter) and `x-session-affinity` (Fireworks). OrcaRouter adds `X-OrcaRouter-Session-Id` per session and seat. Hugging Face derives its own `X-HF-Session-Id`; Cerebras hashes session, seat and model for `prompt_cache_key`.
- **Field refusal:** `sendWithCacheField` in `cacheFieldRetry.ts` retries once without a rejected body field on HTTP 400 or 422 and remembers the refusal by session, URL, field and scope. Shared chat and xAI Responses use it for `prompt_cache_key`; Bedrock also uses it for `stream_options`. It does not strip affinity headers.
- Use a loopback route fixture when testing SSE chunking, tool fragments, usage spellings, error envelopes, dispatch, auth refresh or settlement.
