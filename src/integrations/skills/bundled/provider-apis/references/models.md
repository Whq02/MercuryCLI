# Model and route facts

This reference carries no model inventory: read model IDs, tiers and display names from `src/models/roads/modelRegistry.ts`, the family `*Catalogue.ts` modules, the `src/models/facts/pins/*Pins.ts` tables, and the live reader `src/models/roads/catalogueOnDemand.ts` — the current catalogue, never a copy (`src/models/roads/catalogueAdmission.ts` owns list admission). Capability, effort and pricing owners: `src/models/facts/capabilities.ts`, `src/models/effort/effort.ts`, `src/models/usage/modelCost.ts`.

**CODE inspected 2026-11-22:**
- `src/models/roads/idSpaces.ts` (`recognizeModelId`, `PROVIDER_ID_SPACES`, `LIVE_LIST_FAMILIES`) resolves qualified namespace → exact ID → cached live list → aliases/prefixes. `src/models/roads/routeLaw.ts` owns wire-ID grammar: strip only Mercury carrier prefixes/annotations, never the vendor's slug.
- `src/models/facts/pins/mistralPins.ts` (`MISTRAL_HOSTED_DEEPSEEK_IDS`) overrides native-looking prefixes for exact hosted IDs. `src/models/roads/homeLaneAdmission.ts` owns explicit gateway/pin admission; unrecognised IDs never enter the home lane.

**Pin rows (CODE inspected 2026-12-10):**
- A row in a `*Pins.ts` table carries its own `observedAt` date and `source` page. Add or change one only from that page read on the day, and stamp both on the row; a model the provider no longer serves leaves the table in the same change.
- `src/models/facts/pins/gptPins.ts`: an OpenAI row's page is `https://developers.openai.com/api/docs/models/<id>.md`. **LIVE pages read 2026-12-10:** `gpt-6-cyber` ("Your organization needs Daybreak Red access and approval"; 1,050,000 context window, 922,000 maximum input, 128,000 output, a cache-write price, other prices above 272K input tokens) and `gpt-5.2` (400,000 and 128,000; `reasoning.effort` `none` by default to `xhigh`; no cache-write price; no `tool_search` among its Responses tools). A row with `cacheWritePerMtok` is priced for 30-minute and 12-hour writes (`src/models/usage/modelCost.ts`).
- `src/models/facts/pins/mistralPins.ts`: a typed `zai-glm-…` id is Mistral's hosted row, with Mistral's efforts and prices, never Z.AI's `glm-…`; `zai-glm-5` and `zai-glm-latest` are aliases of the GLM 5.3 row.

Keep offered list, selected model and served model distinct (a public model page does not prove account access). Before changing capabilities or limits, read the model/endpoint's source in `live-sources.md` and stamp the date; never infer an absent billing API from an inference page.
