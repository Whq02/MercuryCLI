# The cost savings on every wire form

Version 3, 20 December 2026. Build: main 22b3f0cb4 with the lane tip 116d59771 (Together's key).

## Method

One headless run on each road, on the stand-in build (`drive/standin/loopbuild.sh`, `drive/standin/standin.py`).
No paid call. The same project (a git project with `calc.py` and `test_calc.py`) and the same prompt on each road:
`TOOLCALL Grep {"pattern":"def ","path":"test_calc.py"}`. The prompt names a test file, so the working set holds only a file that the prompt names.
Request 1 shows the system text, the tools and the first message. Request 2 shows the Grep result.
A second run on each road starts one session in each of two folders against one stand-in. The stand-in keeps a cache by each provider's documented rule and says what the second folder read.
The files: `every-road/<road>.json` (what request 1 and request 2 hold), `every-road/two-folders.txt` (the second folder), `every-road/roads.py` and `every-road/two.py` (the runs), `every-road/look.py` and `every-road/evidence.py` (the reading).

## The savings

1. The two sentences that end the system prompt: "After a change, run the test that the user names. Run all the tests only when no smaller test includes the change."
2. ChangeSet waits behind ToolSearch.
3. A working set that only repeats the prompt's files is not sent.
4. The lean Grep, Edit and shell results.
5. What is constant comes first: the tools, the system text, the constant reminders, then the session's lines, the environment and the prompt.
6. The cache is asked for as long as the provider gives it.

## The table

| Wire form (host, model in the run) | 1 sentences | 2 ChangeSet | 3 working set | 4 lean results | 5 constant first | 6 cache life | Second folder reads |
|---|---|---|---|---|---|---|---|
| Messages (api.anthropic.com, claude-opus-5-5) | applied | applied: 8 tools in full, 50 held, the line in the deferred list | applied | applied | applied | applied: one hour on the tools, the system text and the skills reminder; five minutes on the conversation | 30,037 of 30,607 |
| Responses (api.openai.com, gpt-5.5) | applied | applied by c905ef29e: 8 function tools in full, ChangeSet in the `syntax` group behind tool search | applied | applied | applied: MCP, skills, session lines, environment, prompt (the wire's tool search holds the names, so there is no deferred list) | the provider's default: no field to send (note A) | 32,553 of 33,120 |
| Responses (api.openai.com, gpt-6.3-astra) | applied | applied by c905ef29e | applied | applied | applied by f0919ff73 (note G) | applied by 32648daa3: 12 hours on the developer message, the short life on the conversation (note B) | 30,987 of 32,346 (0 before f0919ff73) |
| Chat completions (api.mistral.ai, mistral-medium-3-5) | applied | applied: 8 tools in full, the line in the deferred list | applied | applied | applied by 0b1b70c00 (note H) | nothing to ask: the key is the only control (note H) | 5,908 of 6,475 (0 before 0b1b70c00) |
| Chat completions (api.together.ai, moonshotai/Kimi-K3) | applied | applied | applied | applied | applied by 116d59771 (note I) | nothing to ask (note I) | 5,908 of 6,351 (0 before 116d59771) |
| Chat completions (api.moonshot.ai, kimi-k3.1-pro) | applied | applied | applied | applied | applied | five minutes, the provider's default; one hour is not asked (note J) | 0 of 6,479 on the stand-in, which keeps a cache for each key (note J) |
| Chat completions (api.deepseek.com) | applied | applied | applied | applied | applied | nothing to ask (note C) | 5,911 of 6,477 |
| Gemini generateContent (generativelanguage.googleapis.com) | applied | applied | applied | applied | applied | nothing to ask (note D) | 5,856 of 6,409 |
| Bedrock (bedrock-runtime.<region>.amazonaws.com, `/openai/v1/chat/completions`, global.amazon.ergo-1.0) | applied | applied | applied | applied | applied | nothing to ask (note E) | 5,920 of 6,493 |
| Devin (server.codeium.com, the Connect wire) | applied | applied: no ChangeSet schema in the body, the line in the deferred list | applied | built before the road (the Devin stand-in makes no Grep call) | applied: deferred list, MCP, skills, session lines, environment, prompt | the wire has no cache field | not counted: the Devin stand-in keeps no cache |
| A local server (llama.cpp, `/v1/chat/completions`, the local prompt profile) | applied | applied: 7 tools in full, the line in the deferred list | applied | applied | applied by 3503a3385 (note F) | no lifetime to ask: the server keeps its own prompt cache | 3,477 of 3,956 |

The last column is in the stand-in's tokens (characters divided by 4). It includes the tools on the wires that send them in each request.

## Notes

A. OpenAI, models before GPT-5.6. The provider's page (developers.openai.com/api/docs/guides/prompt-caching, read 20 December 2026): the control is `prompt_cache_retention` with `in_memory` or `24h`; "No additional cache-write charge"; "Organizations without Zero Data Retention enabled default to 24h". The longest life is the default, so the request sends nothing.

B. OpenAI, GPT-5.6 and later. The same page: the control is `prompt_cache_options.ttl` or a `ttl` on a breakpoint; `"30m"` is the default and `"12h"` is available in the Responses API; a write costs "1.25× for "30m"; 2.5× for "12h"". The request now sends `prompt_cache_breakpoint: {"mode":"explicit","ttl":"12h"}` on the developer message by default. The setting `routing.openai.promptCacheTtl` with the value `30m` keeps 30 minutes.

C. DeepSeek. The provider's page (api-docs.deepseek.com/guides/kv_cache, read 20 December 2026): the cache "is enabled by default for all users"; there is no parameter; an entry "will be automatically cleared, usually within a few hours to a few days".

D. Gemini. The provider's page (ai.google.dev/gemini-api/docs/caching, read 20 December 2026): "Implicit caching is enabled by default on all Gemini 2.5 and newer models"; it "offers no guaranteed retention window", with "a best-effort time to live (TTL) of up to 24 hours"; "All Gemini 4 models support implicit caching only". There is no lifetime to ask for.

E. Bedrock. The model card (docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html, read 20 December 2026): "Implicit prompt caching — Yes", and one price line, "Cache write (TTL 30 mins)". The prompt caching page (docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html): implicit caching needs "No cache controls or breakpoints" in the request, and Ergo-1.0 has one TTL, 30 minutes. There is no longer life to ask for. Also mended on this road by 63b5a7a39: a Bedrock key now signs a request in each AWS Region (before, each Region but us-west-2 gave "No registered sign-in matches this provider and host").

F. A local server. Before 3503a3385 the working directory line, the memory folder line and the files line were in the system text, at character 3,581 of 5,257, ahead of 1,676 characters of constant system text and the three constant reminders. Now the system text (4,425 characters) holds no folder line. The three lines are in the first message after the constant reminders, with the lineage, the scratchpad line and the git status.

G. The cache key. Before f0919ff73 the `prompt_cache_key` held a digest of the project folder. OpenAI's page says a supplied key "separates cache reuse between groups of requests", and from GPT-5.6 the cache is kept for each key. So a session in a second folder read nothing and wrote the head again. The key now names the provider, the model, the head and the seat.

H. Mistral. The provider's page (docs.mistral.ai/inference/conversations/advanced/prompt-caching, read 20 December 2026): "Set the same prompt_cache_key on requests that are likely to share a prefix"; the page names "Applications that reuse the same system prompt" as a use; there is no lifetime parameter. Before 0b1b70c00 the key was the conversation's. It is the head's key now, so a new session and a turn use the same key.

I. Together. The provider's page (docs.together.ai/docs/inference/chat/prompt-caching, read 20 December 2026): "Set prompt_cache_key to a stable string on requests that share a prefix, such as a conversation ID or a version name for your application's system prompt"; "Cache entries typically last about an hour"; there is "no cache ID or expiry setting to manage". Before 116d59771 the key was the conversation's. It is the head's key now.

J. Moonshot. The provider's page (platform.kimi.ai/docs/guide/context-caching, read 20 December 2026): a request with no `prompt_cache_options` writes "with a 5m TTL by default"; `prompt_cache_options.ttl` takes `5m` or `1h`; `mode` "currently supports only implicit"; a one-hour write costs two times a five-minute write; "Cache is isolated by organization (org): shared within an organization". The lifetime is for the whole request, so one hour would double the write price of the conversation as well as of the head. The request does not ask for it. The request sends the conversation's key as `prompt_cache_key`; the page names no key, so the key is not changed and the stand-in's count for the second folder does not show the provider's rule.
