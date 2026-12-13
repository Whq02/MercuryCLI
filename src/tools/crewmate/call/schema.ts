import { z } from 'zod'
import { semanticBoolean } from '../../kit/semanticBoolean.js'
import { EFFORT_LEVELS, type EffortLevel } from '../../../models/effort/effortLadder.js'
import { lazySchema } from '../../../platform/primitives/lazySchema.js'
import { MERCURY_CREW_AGENT_TYPE } from '../../kit/names/crewmate.js'
import type { CrewmateToolProgress, ShellProgress } from '../../kit/toolProgress.js'
import type { describeAgentRuntimeRef } from '../../../models/roads/primaryBackend.js'
import { CREW_PAYLOADS_BRIEF_WORDS, crewPayloadsField } from '../../../crew/payloads/contracts.js'
import { CLOUD_RUNNER_MODE_DEFAULT } from '../../../platform/settings/cloudRunnerModes.js'
import { getSettingsForSource } from '../../../platform/settings/settings.js'
export type Progress = CrewmateToolProgress | ShellProgress
export const BACKGROUND_TASKS_DISABLED = false

export const DEFAULT_AGENT_TYPE = MERCURY_CREW_AGENT_TYPE

export type CrewmateToolInput = {
  description: string
  prompt: string
  payloads?: string[]
  name?: string
  team?: string
  crewmate_type?: string
  captain?: boolean
  model?: string
  mode?: string
  effort?: EffortLevel
  cwd?: string
  worktree_at?: string
  review_receipt?: string
  isolation?: 'worktree'
  merge_back?: boolean
  leases?: string[]
  strict_leases?: boolean
  run_in_background?: boolean
  output_schema?: Record<string, unknown>
  schema_mode?: 'permissive' | 'strict'
  cloud?: {
    target: string
    model_budget_usd?: number
    max_calls?: number
    cap_usd?: number
    max_seconds?: number
    cache_volume?: string
  }
}
const CWD_PARAM_DESCRIPTION =
  "Absolute starting directory. Starting outside the session's folder asks for permission; with isolation, its repository supplies the worktree that becomes the child's directory."

const TEAM_PATTERN = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,79}$/u

const cloudPlacementSchema = () =>
  z
    .object({
      target: z.string().min(1).describe('Cloud target: box:NAME, modal[:im-ID], or vast[:ID].'),
      model_budget_usd: z.number().positive().optional().describe('Model call budget in USD; in auto mode bounded by user settings.'),
      max_calls: z.number().int().positive().optional().describe('Maximum model calls; in auto mode bounded by user settings.'),
      cap_usd: z.number().positive().optional().describe('Modal compute cap in USD; in auto mode bounded by user settings.'),
      max_seconds: z.number().int().positive().optional().describe('Compute time limit in seconds; in auto mode bounded by user settings.'),
      cache_volume: z.string().optional().describe('Existing Modal cache volume name.'),
    })
    .strict()
    .optional()
    .describe('Run this crewmate on a Linux machine you rent or own as a cloud seat on the crew board; omitted runs locally.')

const buildInputSchema = (withCloud: boolean) =>
  z
    .object({
      description: z.string().describe('Short (3-5 word) task summary'),
      prompt: z
        .string()
        .describe(
          'Task brief: objective, evidence, boundaries, acceptance criteria and whether to implement or research.',
        ),
      payloads: crewPayloadsField(CREW_PAYLOADS_BRIEF_WORDS),
      crewmate_type: z
        .string()
        .optional()
        .describe(`Crewmate type (default ${DEFAULT_AGENT_TYPE}).`),
      model: z
        .string()
        .optional()
        .describe(
          "Exact model id or family word; read mercury://models. [1m] selects the 1M variant; your own family keeps your exact model. Overrides the agent definition; omitted, the definition's model, else the configured crewmate default, else yours. Follow the operator's model and effort; never downgrade to obtain read-only scoping.",
        ),
      effort: z
        .enum(EFFORT_LEVELS)
        .optional()
        .describe(
          "Reasoning effort; omitted, the agent definition's effort, else the configured crewmate default (high unless the operator changed it), never the parent level. An unsupported level maps to the nearest served level; models without effort control ignore it.",
        ),
      ...(BACKGROUND_TASKS_DISABLED
        ? {}
        : {
            run_in_background: semanticBoolean(z.boolean().optional()).describe(
              'Run asynchronously: acknowledge now, notify on completion.',
            ),
          }),
      name: z
        .string()
        .refine(value => !value.includes('@') && value !== '*', {
          message:
            'A crewmate name must be addressable on the crew board and by ResumeCrewmate: it cannot contain "@" or be "*".',
        })
        .optional()
        .describe(
          'Seat name for later messages and additional work; omitted, the crewmate runs its brief once.',
        ),
      team: z
        .string()
        .regex(TEAM_PATTERN)
        .refine(value => value.toLowerCase() !== 'all' && value.toLowerCase() !== 'general')
        .optional()
        .describe('Crew-board team label (delivery only, not privacy).'),
      captain: z
        .boolean()
        .optional()
        .describe(
          'Appoint this named seat as its team captain. Requires name, team and the lead; a team of five or more needs one before its fifth seat.',
        ),
      isolation: z
        .literal('worktree')
        .optional()
        .describe(
          'Temporary git worktree; kept unlocked when the crewmate ends, with its path and branch in the result.',
        ),
      worktree_at: z
        .string()
        .optional()
        .describe("With isolation 'worktree': commit ref for a detached, frozen worktree."),
      merge_back: semanticBoolean(z.boolean().optional()).describe(
        "With isolation 'worktree': true folds the finished lane onto the branch it was cut from, landing only when fold.verifyCmd passes (the result carries the verdict); false keeps the worktree even when fold.auto is on.",
      ),
      leases: z.array(z.string()).optional().describe(
        "Project-relative files, or directories ending in '/', leased to the crewmate before its first turn: it writes in the repository only under them, and another agent's write to them is refused. A path another live holder leases fails the launch, naming the holder.",
      ),
      strict_leases: semanticBoolean(z.boolean().optional()).describe(
        'false: the leases still protect its files, and it may also write elsewhere (default true when leases are given).',
      ),
      cwd: z.string().optional().describe(CWD_PARAM_DESCRIPTION),
      review_receipt: z
        .string()
        .optional()
        .describe(
          'Absolute path to existing Markdown report outside worktree; only "## Review" may be edited (requires isolation + worktree_at).',
        ),
      output_schema: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          "JSON Schema for the final answer; it overrides the agent definition's outputSchema. The result carries the checked JSON with status valid, repaired (valid after a repair turn), missing or invalid; valid means schema-valid, not independently verified.",
        ),
      schema_mode: z
        .enum(['permissive', 'strict'])
        .optional()
        .describe(
          '\'strict\' (default with a schema from this call or the agent definition) fails the call when no payload passed after two repair turns; \'permissive\' returns the prose under status "missing" or "invalid".',
        ),
      ...(withCloud ? { cloud: cloudPlacementSchema() } : {}),
    })
    .refine(
      value =>
        value.captain !== true ||
        (typeof value.name === 'string' &&
          value.name.trim() !== '' &&
          typeof value.team === 'string' &&
          value.team !== ''),
      { message: 'A captain launch needs name and team.' },
    )

const localInputSchema = lazySchema(() => buildInputSchema(false))
const cloudInputSchema = lazySchema(() => buildInputSchema(true))

export function inputSchema() {
  const mode = getSettingsForSource('userSettings')?.cloudRunners?.mode ?? CLOUD_RUNNER_MODE_DEFAULT
  return mode === 'off' ? localInputSchema() : cloudInputSchema()
}

export const PROMOTED_NARRATION_NOTE =
  '[The crewmate stopped part-way through a turn — what follows is its most recent narration, not a final report.]'

const crewmateToolResultSchema = lazySchema(() =>
  z.object({
    agentId: z.string(),
    outcome: z
      .discriminatedUnion('status', [
        z.object({ status: z.literal('completed'), promotedNarration: z.boolean() }),
        z.object({ status: z.literal('failed'), reason: z.enum(['provider-declined', 'schema-mismatch', 'loop-stopped']), error: z.string() }),
      ])
      .optional(),
    structured: z
      .object({ data: z.unknown().optional(), error: z.string().optional(), source: z.enum(['dispatch', 'agent-definition', 'built-in']), mode: z.enum(['permissive', 'strict']), repairTurns: z.number().optional() })
      .optional(),
    agentType: z.string().optional(),
    content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
    totalToolUseCount: z.number(),
    totalDurationMs: z.number(),
    totalTokens: z.number().optional(),
    costUSD: z.number().optional(),
    unpricedTurns: z.number().optional(),
    usage: z.object({
      input_tokens: z.number(),
      output_tokens: z.number(),
      context_input_tokens: z.number().optional(),
      cache_creation_input_tokens: z.number().nullable(),
      cache_read_input_tokens: z.number().nullable(),
      server_tool_use: z.object({ web_search_requests: z.number(), web_fetch_requests: z.number() }).nullable(),
      service_tier: z.enum(['standard', 'priority', 'batch']).nullable(),
      cache_creation: z.object({ ephemeral_1h_input_tokens: z.number(), ephemeral_5m_input_tokens: z.number() }).nullable(),
    }).optional(),
  }),
)

export type CrewmateToolResult = z.input<ReturnType<typeof crewmateToolResultSchema>>

export const outputSchema = lazySchema(() =>
  z.union([
    crewmateToolResultSchema().extend({
      status: z.literal('completed'),
      prompt: z.string(),
      worktreePath: z.string().optional(),
      worktreeBranch: z.string().optional(),
    }),
    crewmateToolResultSchema().extend({
      status: z.literal('failed'),
      error: z.string(),
      prompt: z.string(),
      lastCalls: z.array(z.string()).optional(),
      worktreePath: z.string().optional(),
      worktreeBranch: z.string().optional(),
    }),
    z.object({
      status: z.literal('async_launched'),
      agentId: z.string().describe("The launched crewmate's id"),
      description: z.string().describe('The task description'),
      prompt: z.string().describe('The prompt handed to the crewmate'),
      outputFile: z.string().describe('Output-file path for progress checks'),
      canReadOutputFile: z
        .boolean()
        .optional()
        .describe('Whether the caller can read the output file'),
      modelNote: z.string().optional().describe('The engine note'),
      agentName: z
        .string()
        .optional()
        .describe('The name the launch gave the crewmate — an address beside the id'),
      backgroundReason: z
        .enum([
          'turn-interrupted',
          'backgrounded',
          'agent-type',
          'sibling-ended',
          'message-queued',
        ])
        .optional()
        .describe(
          'Why a foreground ask ran in the background: the turn was interrupted, the crewmate was moved, the type always does, a sibling crewmate failed or stopped and the group wait returned, or the operator sent a message while the crewmate held the turn',
        ),
      siblingEnd: z
        .object({
          taskId: z.string(),
          description: z.string(),
          status: z.enum(['failed', 'stopped']),
          error: z.string().optional(),
        })
        .optional()
        .describe('The sibling whose failure or stop returned the group wait'),
    }),
  ]),
)

export type CrewmateToolOutput = z.infer<ReturnType<typeof outputSchema>> & {
  isAsync?: true
  agentName?: string
  runtimeRef?: ReturnType<typeof describeAgentRuntimeRef>
}
