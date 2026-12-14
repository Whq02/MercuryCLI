# Mercury skills

This folder holds the source of eight bundled skills. Each skill is a directory with a `SKILL.md`: front matter (`description`, and optionally `argument-hint` and `user-invocable`) and the body Mercury loads when the skill runs. Three skills also carry a `references/` folder of pages the skill reads when it needs them: `extension-maker`, `image-generation` and `provider-apis`.

| Skill | Use |
|---|---|
| `code-review` | reviewing local changes, a commit, a branch or a pull request with mechanical checks, parallel finders and cross-family verification |
| `deep-research` | multi-source research with angle fan-out, source extraction, independent verification and cited synthesis |
| `extension-maker` | building or repairing a Mercury extension or catalogue |
| `image-generation` | making or editing images and video with Mercury image generation: prompts, reference images, pixel art, pipelines, workflows and upscaling |
| `mcp-smithy` | building an MCP server for a Mercury session and proving its tool contract |
| `provider-apis` | building or changing a model-provider road: request shapes, streaming, tools, caching and usage |
| `research` | researching papers or a document corpus and producing a cited report with document deliverables (invoked by the model, not a slash command) |
| `skill-forge` | writing or fixing a Mercury `SKILL.md` and its discovery rules |

The reference pages of `provider-apis` cover:
- Anthropic Messages;
- the Responses roads of OpenAI, OpenRouter, xAI, OpenCode Zen and compatible endpoints;
- the shared chat-completions transport;
- the native chat roads of Moonshot/Kimi, DeepSeek, xAI, Meta, Z.AI, Gemini, Mistral, Qwen, MiniMax and Cohere;
- the hosted chat roads of OpenRouter, Hugging Face, Nous, OpenCode Zen, Together, Groq, Cerebras, Fireworks, Melious, OrcaRouter, Amazon Bedrock and Devin;
- custom endpoints, built-in key hosts and sign-ins, and local engines: Mercury's engine, vLLM, SGLang, llama.cpp, Ollama, LM Studio and rented GPU hosts;
- compute hosts for cloud runners: Vast.ai, Modal and computers you own;
- model ids, vendor source URLs, and loopback proof fixtures.

## Generating the bundled copies

`scripts/skills/gen-bundled.ts` turns each skill here into modules under `src/integrations/skills/bundled/`, which the build compiles in.

- `bun scripts/skills/gen-bundled.ts` regenerates every skill.
- `bun scripts/skills/gen-bundled.ts mcp-smithy` regenerates one skill.
- `bun scripts/skills/gen-bundled.ts --check` reports drift without writing.

A full run also removes the generated modules of a skill whose folder is gone; modules without the generator's `GENERATED_BY` marker stay. Skill names match `[a-z0-9][a-z0-9_-]*`. A new skill is registered in `src/integrations/skills/bundled/index.ts` with the import and call lines the generator prints.

The other bundled skills, including `loop`, `schedule`, `keybindings-help` and `mercury-docs`, are written directly in `src/integrations/skills/bundled/`. The build packs `README.md` and the tracked `docs/*.md` pages for `mercury-docs`. Edit the pages and rebuild; the skill generator does not copy them.

When a skill with references runs, Mercury writes them under its temporary directory to `bundled-skills/<version>-<nonce>/<skill>` and names that folder as the skill's base directory. After a build, `bun scripts/prompt/prove-shipped-skills.ts` checks what `provider-apis` and `mercury-docs` ship.
