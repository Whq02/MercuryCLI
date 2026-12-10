import { z } from 'zod'
import { listedCheck, listedTool } from '../kit/listedTool.js'
import { getPrompt, WEB_FETCH_TOOL_NAME } from './prompt.js'
import { WEB_FETCH_TOOL_META } from '../kit/meta/webFetch.js'
import { passedOver } from '../../platform/errors/passedOver.js'

export const inputSchema = z
  .strictObject({
    url: z.string().url().optional().describe('Single URL (use url or urls)'),
    urls: z
      .array(z.string().url().max(2000))
      .min(1)
      .max(3)
      .optional()
      .describe(
        '1–3 URLs in order, each with its own result and permission; page text is bounded to 38,000 bytes each, total result 132,000 bytes',
      ),
    from: z.number().int().nonnegative().optional().describe('Continue at the character offset the previous result names'),
    prompt: z.string().optional().describe('Ask a model for a reading of the page; omit to receive the page’s own words'),
  })
  .refine(input => (input.url === undefined) !== (input.urls === undefined), {
    message: 'Pass either url or urls, not both',
  })

export type Input = z.infer<typeof inputSchema>

const fetchResultSchema = z.object({
  bytes: z.number().describe('Byte size of the fetched content'),
  code: z.number().describe('HTTP status code of the response'),
  codeText: z.string().describe('HTTP status text of the response'),
  result: z.string().describe('The processed result of the fetch'),
  durationMs: z.number().describe('Elapsed fetch time in milliseconds'),
  url: z.string().describe('The URL that was fetched'),
})

export type FetchResult = z.infer<typeof fetchResultSchema>

const outputSchema = fetchResultSchema.extend({ results: z.array(fetchResultSchema).optional() })
export type Output = z.infer<typeof outputSchema>

export const WebFetchTool = listedTool({
  name: WEB_FETCH_TOOL_NAME,
  userFacingName: WEB_FETCH_TOOL_META.userFacingName,
  searchHint: 'fetch public pages as text or saved documents',
  searchKeywords: ['fetches', 'extracts', 'content', 'URL'],
  shouldDefer: true,
  isReadOnly: WEB_FETCH_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  maxResultSizeChars: 140_000,
  inputSchema,
  outputSchema,
  async description(input?: Partial<Input>) {
    if (input?.url) {
      try {
        return `Mercury wants to fetch content from ${new URL(input.url).hostname}`
      } catch (error) {
        passedOver(error)
      }
    }
    return 'Mercury wants to fetch content from this URL'
  },
  async prompt() {
    return getPrompt()
  },
  getToolUseSummary: WEB_FETCH_TOOL_META.getToolUseSummary,
  getActivityDescription: WEB_FETCH_TOOL_META.getActivityDescription,
  validateInput: listedCheck(WEB_FETCH_TOOL_NAME, 'validateInput'),
  checkPermissions: listedCheck(WEB_FETCH_TOOL_NAME, 'checkPermissions'),
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: output.result,
    }
  },
  extractSearchText(output: Output) {
    return output.result
  },
})
