# Custom, local and rented engines

Paths are relative to `src/models/roads/` unless prefixed with `src/` (code map 2026-12-13; engine URLs in `live-sources.md`). Verify the actual engine version and chat template rather than trusting an OpenAI-compatible label.

- **Compat & Responses:** `openaicompat/compatCallModel.ts`, `openaicompat/compatAccounts.ts`, `openaicompat/compatProbe.ts`, `openaicompat/compatWire.ts` and `openaicompat/compatPrefixCache.ts` own configured/rented endpoints, dialect probing and prefix-cache reuse; Responses uses `openaicompat/compatResponsesTransport.ts`.
- **Mercury's engine:** `local/localDiscovery.ts`, `local/helperModel.ts`, `src/models/local-engine/serve.ts` and `src/models/local-engine/server/serve.ts` own the `llama.cpp` server Mercury starts itself and the helper model.
- **vLLM:** check the discovered model and chat template before setting `reasoning_effort` in `openaicompat/compatWire.ts`.
- **SGLang:** `openaicompat/compatProbe.ts` checks `/model_info` and legacy `/get_model_info`. `openaicompat/compatWire.ts` sets `chat_template_kwargs` for thinking and history (**UNRESOLVED** across all model templates; check engine/model version).
- **llama.cpp:** `slots`/`props`, `cache_prompt` and template effort come from the server profile (`props` vision support is distinct from model-name heuristics; slots never authorize cross-conversation replay).
- **Ollama:** `local/ollamaChatTransport.ts` owns native `/api/chat`, `think` and context options (`truncate`/`num_batch` are CODE choices).
- **LM Studio:** `local/localDiscovery.ts` loads via `POST /api/v1/models/load`. Check the served instance and context after loading; a model ID alone does not identify the instance.

`local/localCallModel.ts`, `local/localDiscovery.ts`, `local/localWindow.ts` and `src/models/roads/localPromptProfile.ts` own served-model/window state and the local prompt profile; `local/toolDialect.ts` and `local/toolCallMarkup.ts` supply text tool-call markup when native tool calling is absent or deferred tools are text-declared. `src/models/hosting/vendors/client.ts` and `src/models/hosting/costs.ts` track rented compute/storage spend separately from token usage (`src/models/usage/modelCost.ts`) and prefix-cache reuse.
