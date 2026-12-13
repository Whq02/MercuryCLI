# Model and route facts

Use `mercury://models/known` for the IDs this build knows, not as evidence of access. `knownModelsReference` in `src/integrations/resources/adapters/models.ts` reads `src/models/facts/builtInModelTable.ts` for Claude, `src/models/catalogue/bareFamilyWords.ts` for family defaults and the provider tables in `src/models/facts/pins/`. `mercury://models` reads the signed-in accounts' catalogues instead.

For routing and list admission, trace `src/models/roads/modelRegistry.ts`, the family `*Catalogue.ts` modules, `src/models/roads/catalogueOnDemand.ts` and `src/models/roads/catalogueAdmission.ts`. For limits, effort and prices, read `src/models/facts/capabilities.ts`, `src/models/effort/effort.ts` and `src/models/usage/modelCost.ts`.

**CODE inspected 2026-12-13:**
- `src/models/roads/idSpaces.ts` (`recognizeModelId`, `PROVIDER_ID_SPACES`, `LIVE_LIST_FAMILIES`) resolves qualified namespace → exact ID → cached live list → aliases/prefixes. `src/models/roads/routeLaw.ts` owns wire-ID grammar: strip only Mercury carrier prefixes/annotations, never the vendor's slug.
- `src/models/facts/pins/mistralPins.ts` (`MISTRAL_HOSTED_DEEPSEEK_IDS`) overrides native-looking prefixes for exact hosted IDs. `classifyAfterLiveLists` in `src/models/roads/callModelRouter.ts` rechecks an unknown bare ID after reading live lists. `src/models/roads/homeLaneAdmission.ts` refuses unrecognised IDs before a first-party Anthropic request; a configured gateway can accept its own IDs.

**Pin rows (CODE inspected 2026-12-13):**
- Check the row and family constants for the source and observation date. For additions or changes, read the provider's current page and record `source` and `observedAt` on the row. Distinguish deprecation from retirement: a deprecated model may still serve existing accounts. Remove retired rows when the provider confirms shutdown.
- `src/models/facts/pins/gptPins.ts`: check `https://developers.openai.com/api/docs/models/<id>.md` and the pricing and deprecation pages. A missing card alone does not mean shutdown. **LIVE pages read 2026-12-13:** `gpt-6-cyber` ("Your organization needs Daybreak Red access and approval"; 1,050,000 context window, 922,000 maximum input, 128,000 output, a cache-write price, other prices above 272K input tokens) and `gpt-5.2` (400,000 context, 128,000 output; `reasoning.effort` from `none` (default) to `xhigh`; no cache-write price; no `tool_search` among its Responses tools). Use `gptPriceTierFor` with the request date and input count: an announced price may already apply. `src/models/usage/modelCost.ts` prices 30-minute and 12-hour writes separately for rows with `cacheWritePerMtok`.
- `src/models/facts/pins/mistralPins.ts`: a typed `zai-glm-…` id is Mistral's hosted row, with Mistral's efforts and prices, never Z.AI's `glm-…`; `zai-glm-5` and `zai-glm-latest` are aliases of the GLM 5.3 row.

Keep offered list, selected model and served model distinct (a public model page does not prove account access). Before changing capabilities or limits, read the model/endpoint's source in `live-sources.md` and stamp the date; never infer an absent billing API from an inference page.
