import { z } from 'zod'

import type { ToolPermissionContext, ToolUseContext, ValidationResult } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import { createPermissionRequestMessage } from '../../permissions/rules/decision/requestMessage.js'
import { getRuleByContentsForToolName } from '../../permissions/rules/decision/rules.js'
import { suggestionForExactCommand } from '../../permissions/rules/shellRuleMatching.js'
import { ruleSentence } from '../../permissions/rules/ruleReason.js'
import type { PermissionDecisionReason } from '../../permissions/rules/permissionResult.js'
import type { PermissionResult, PermissionRule } from '../../permissions/rules/permissions.js'
import { isPreapprovedHost } from './preapproved.js'
import { getPrompt, WEB_FETCH_TOOL_NAME } from './prompt.js'
import { WEB_FETCH_TOOL_META } from '../kit/meta/webFetch.js'
import { metadataRefusal } from './privateHost.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { webFetchRuleMatches } from '../../permissions/rules/webFetchRuleMatches.js'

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

function ruleContentFor(input: Input): string {
  try {
    return `domain:${new URL(input.url ?? '').hostname}`
  } catch {
    return `input:${JSON.stringify(input)}`
  }
}

function matchingRule(
  context: ToolPermissionContext,
  requestContent: string,
  behavior: 'allow' | 'deny' | 'ask',
): PermissionRule | undefined {
  const rules = getRuleByContentsForToolName(context, WEB_FETCH_TOOL_NAME, behavior)
  const exact = rules.get(requestContent)
  if (exact !== undefined) return exact
  for (const [content, rule] of rules) if (webFetchRuleMatches(content, requestContent)) return rule
  return undefined
}

function ruleReason(
  rule: PermissionRule | undefined,
  requestContent: string,
  behavior: 'allow' | 'deny' | 'ask',
): Extract<PermissionDecisionReason, { type: 'rule' }> {
  return {
    type: 'rule',
    rule: rule ?? {
      source: 'localSettings',
      ruleBehavior: behavior,
      ruleValue: { toolName: WEB_FETCH_TOOL_NAME, ruleContent: requestContent },
    },
  }
}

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
  validateInput(input: Input): ValidationResult {
    const parsed = inputSchema.safeParse(input)
    if (!parsed.success) {
      return {
        result: false,
        message: `The URL "${input.url ?? input.urls?.[0] ?? ''}" could not be parsed.`,
        meta: { reason: 'invalid_url' },
        errorCode: 1,
      }
    }
    return { result: true }
  },
  async checkPermissions(input: Input, context: ToolUseContext): Promise<PermissionResult> {
    if (input.urls !== undefined && input.url === undefined) {
      return { behavior: 'allow', updatedInput: input }
    }
    const url = input.url ?? ''
    const refused = metadataRefusal(url)
    if (refused !== null) {
      return {
        behavior: 'deny',
        message: refused,
        decisionReason: { type: 'other', reason: refused },
      }
    }
    try {
      const parsed = new URL(url)
      if (isPreapprovedHost(parsed.hostname, parsed.pathname)) {
        return {
          behavior: 'allow',
          updatedInput: input,
          decisionReason: { type: 'other', reason: 'Preapproved documentation host' },
        }
      }
    } catch (error) {
      passedOver(error)
    }
    const permissionContext = context.getAppState().toolPermissionContext
    const requestContent = ruleContentFor(input)
    const denyRule = matchingRule(permissionContext, requestContent, 'deny')
    if (denyRule !== undefined) {
      return {
        behavior: 'deny',
        message: ruleSentence(`Fetching ${url}`, 'deny', denyRule),
        decisionReason: ruleReason(denyRule, requestContent, 'deny'),
      }
    }
    const askRule = matchingRule(permissionContext, requestContent, 'ask')
    if (askRule !== undefined) {
      return {
        behavior: 'ask',
        message: ruleSentence(`Fetching ${url}`, 'ask', askRule),
        decisionReason: ruleReason(askRule, requestContent, 'ask'),
        suggestions: suggestionForExactCommand(WEB_FETCH_TOOL_NAME, requestContent),
      }
    }
    const allowRule = matchingRule(permissionContext, requestContent, 'allow')
    if (allowRule !== undefined) {
      return {
        behavior: 'allow',
        updatedInput: input,
        decisionReason: ruleReason(allowRule, requestContent, 'allow'),
      }
    }
    return {
      behavior: 'ask',
      message: createPermissionRequestMessage(WEB_FETCH_TOOL_NAME),
      suggestions: suggestionForExactCommand(WEB_FETCH_TOOL_NAME, requestContent),
    }
  },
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
