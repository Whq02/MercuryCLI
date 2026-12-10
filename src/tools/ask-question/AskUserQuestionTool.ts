import { z } from 'zod'
import { zodToJsonSchema } from '../../platform/primitives/zodToJsonSchema.js'
import { semanticBoolean } from '../kit/semanticBoolean.js'
import { getQuestionPreviewFormat } from '../../boot/process-state/processState.js'
import { buildTool } from '../kit/tool.js'
import { ASK_USER_QUESTION_TOOL_META, lookupFor } from '../kit/meta/askUserQuestion.js'
import {
  ASK_USER_QUESTION_TOOL_CHIP_WIDTH,
  ASK_USER_QUESTION_TOOL_PROMPT,
  DESCRIPTION,
  PREVIEW_FEATURE_PROMPT,
} from './prompt.js'

const RESULT_SIZE_CAP = 100_000

const optionSchema = z.object({
  id: z.string().optional().describe('Answer id (default positional)'),
  label: z.string().describe('1-5 word label'),
  description: z.string().describe('Option meaning/implication'),
  preview: z.string().optional().describe('Focused preview (host-format dependent)'),
})

const questionSchema = z.object({
  id: z.string().optional().describe('Question id in answer (default positional)'),
  decisionId: z
    .string()
    .optional()
    .describe('Interview record key (mercury://interview/<session>/<decisionId>)'),
  question: z.string().describe('Question text; phrase for multi-select when applicable'),
  header: z
    .string()
    .max(ASK_USER_QUESTION_TOOL_CHIP_WIDTH)
    .describe(`Chip label (≤${ASK_USER_QUESTION_TOOL_CHIP_WIDTH} chars)`),
  options: z
    .array(optionSchema)
    .min(2)
    .max(4)
    .describe('Exclusive unless multiSelect; Other free-text answer is supplied automatically'),
  multiSelect: semanticBoolean(z.boolean().default(false)).describe('Allow several answers'),
})

const annotationsSchema = z
  .record(
    z.string(),
    z.object({
      preview: z.string().optional(),
      notes: z.string().optional(),
    }),
  )
  .optional()

const outcomeSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('answers-submitted'),
      decisionRecordId: z.string().optional(),
    }),
    z.object({
      kind: z.literal('discussion-requested'),
      questionId: z.string(),
    }),
    z.object({
      kind: z.literal('cancelled'),
      preserveDraft: semanticBoolean(z.boolean().default(false)),
    }),
  ])
  .optional()

const inputSchemaObject = z
  .strictObject({
    questions: z.array(questionSchema).min(1).max(4),
    answers: z.record(z.string(), z.string()).optional(),
    annotations: annotationsSchema,
    outcome: outcomeSchema,
    metadata: z
      .object({
        source: z.string().optional(),
      })
      .optional(),
  })
  .refine(
    data => {
      const seenQuestions = new Set<string>()
      for (const q of data.questions) {
        if (seenQuestions.has(q.question)) return false
        seenQuestions.add(q.question)
        const seenLabels = new Set<string>()
        for (const opt of q.options) {
          if (seenLabels.has(opt.label)) return false
          seenLabels.add(opt.label)
        }
      }
      return true
    },
    {
      message:
        'Question texts must be unique across the call, and option labels must be unique within each question.',
    },
  )

const modelInputSchemaObject = z.strictObject({ questions: inputSchemaObject.shape.questions })

const outputSchemaObject = z.object({
  questions: z.array(questionSchema),
  answers: z.record(z.string(), z.string()).default({}),
  annotations: annotationsSchema,
  outcome: outcomeSchema,
})

export type Question = z.infer<typeof questionSchema>
export type Input = z.infer<typeof inputSchemaObject>
export type Output = z.infer<typeof outputSchemaObject>

function answersSoFarBlock(output: Output): string {
  const entries = Object.entries(output.answers ?? {})
  if (entries.length === 0) return ''
  const lines = entries.map(
    ([key, value]) => `- ${JSON.stringify(key)} -> ${JSON.stringify(value)}`,
  )
  return `\nAnswers so far:\n${lines.join('\n')}`
}

function typedOutcomeText(output: Output): string | null {
  const outcome = output.outcome
  if (!outcome) return null
  switch (outcome.kind) {
    case 'discussion-requested': {
      const question = output.questions.find(
        q => q.id === outcome.questionId || q.question === outcome.questionId,
      )
      const label = question?.question ?? outcome.questionId
      return (
        `The user wants to DISCUSS the question ${JSON.stringify(label)} before answering. ` +
        'Talk it through with them; the interview session and its drafts are preserved and will resume at this question.' +
        answersSoFarBlock(output)
      )
    }
    case 'cancelled':
      return (
        `The user cancelled the interview${outcome.preserveDraft ? ' (drafts preserved for resume)' : ''}. Do not re-ask these questions now.` +
        answersSoFarBlock(output)
      )
    case 'answers-submitted':
      return null
  }
}


const FULL_HTML_DOC_RE = /<\s*(?:html|body)[\s>]|<!doctype/i
const SCRIPT_OR_STYLE_RE = /<\s*(?:script|style)[\s>]/i
const HTML_ELEMENT_RE = /<[a-zA-Z][^>]*>/

export const AskUserQuestionTool = buildTool({
  name: ASK_USER_QUESTION_TOOL_META.name,
  inputSchema: inputSchemaObject,
  inputJSONSchema: zodToJsonSchema(modelInputSchemaObject),
  outputSchema: outputSchemaObject,
  maxResultSizeChars: RESULT_SIZE_CAP,
  shouldDefer: true,
  searchHint: "present structured questions and collect the user's answers",
  searchKeywords: ['ask', 'multiple-choice'],
  userFacingName: ASK_USER_QUESTION_TOOL_META.userFacingName,
  requiresUserInteraction: () => true,
  isReadOnly: ASK_USER_QUESTION_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    const format = getQuestionPreviewFormat()
    const previewPrompt =
      format === 'markdown' || format === 'html' ? PREVIEW_FEATURE_PROMPT[format] : undefined
    return previewPrompt
      ? `${ASK_USER_QUESTION_TOOL_PROMPT}\n\n${previewPrompt}`
      : ASK_USER_QUESTION_TOOL_PROMPT
  },
  async checkPermissions(input: Input) {
    return {
      behavior: 'ask' as const,
      message: "Answer the assistant's questions?",
      updatedInput: input,
    }
  },
  validateInput(input: Input) {
    if (getQuestionPreviewFormat() !== 'html') {
      return { result: true as const }
    }
    for (const question of input.questions) {
      for (const option of question.options) {
        const preview = option.preview
        if (!preview) continue
        const where = `option "${option.label}" of question "${question.question}"`
        if (FULL_HTML_DOC_RE.test(preview)) {
          return {
            result: false as const,
            errorCode: 1,
            message: `Preview for ${where} is a full HTML document — supply a self-contained fragment without <html>, <body>, or a doctype.`,
          }
        }
        if (SCRIPT_OR_STYLE_RE.test(preview)) {
          return {
            result: false as const,
            errorCode: 1,
            message: `Preview for ${where} contains a <script> or <style> element — use inline style attributes instead.`,
          }
        }
        if (!HTML_ELEMENT_RE.test(preview)) {
          return {
            result: false as const,
            errorCode: 1,
            message: `Preview for ${where} contains no HTML element while the HTML preview format is active — wrap the content in an element.`,
          }
        }
      }
    }
    return { result: true as const }
  },
  async call(input: Input) {
    return {
      data: {
        questions: input.questions,
        answers: input.answers ?? {},
        ...(input.annotations ? { annotations: input.annotations } : {}),
        ...(input.outcome ? { outcome: input.outcome } : {}),
      },
    }
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    const typed = typedOutcomeText(output)
    if (typed !== null) {
      return {
        type: 'tool_result' as const,
        tool_use_id: toolUseID,
        content: typed,
      }
    }
    const lines = output.questions.map((question, index) => {
      const id = question.id || `q${index + 1}`
      const answer = lookupFor(output.answers, question)
      const answerText = answer === undefined ? '(unanswered)' : JSON.stringify(answer)
      let line = `- [${id}] ${JSON.stringify(question.question)} -> ${answerText}`
      const annotation = lookupFor(output.annotations, question)
      if (annotation?.notes) {
        line += `\n  notes: ${JSON.stringify(annotation.notes)}`
      }
      if (annotation?.preview) {
        line += `\n  selected preview:\n${annotation.preview}`
      }
      return line
    })
    return {
      type: 'tool_result' as const,
      tool_use_id: toolUseID,
      content: [
        'User has answered your questions:',
        ...lines,
        "You can now continue with the user's answers in mind.",
      ].join('\n'),
    }
  },
  extractSearchText(output: Output) {
    return Object.entries(output.answers ?? {})
      .map(([key, value]) => `${key} ${value}`)
      .join('\n')
  },
})
