import { registerBundledSkill } from '../bundledSkills.js'
import { getSessionMemoryContent } from '../../../sessions/session-memory/extractionState.js'
import { isFoldBoundaryMessage } from '../../../engine/message-shapes/systemMessages.js'
import { ASK_USER_QUESTION_TOOL_NAME } from '../../../tools/kit/names/askUserQuestion.js'
import type { Message } from '../../../engine/message-shapes/message.js'
import { passedOverAs } from '../../../platform/errors/passedOver.js'

const MESSAGE_SEPARATOR = '\n---\n'

function collectUserMessages(messages: Message[]): string {
  let start = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isFoldBoundaryMessage(messages[i]!)) {
      start = i + 1
      break
    }
  }
  const texts: string[] = []
  for (const message of messages.slice(start)) {
    if (message.type !== 'user') continue
    const content = message.message.content
    const text =
      typeof content === 'string'
        ? content
        : content
            .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
            .map(block => block.text)
            .join('\n')
    if (text.trim() !== '') texts.push(text)
  }
  return texts.join(MESSAGE_SEPARATOR)
}

const TEMPLATE = `---
name: <skill-name>
description: "Use when <triggers and key phrases>. Not for <nearest confusable task>."
allowed-tools: <omit when only Read/Grep/Glob are used; otherwise minimum pattern-scoped grants>
argument-hint: <only when taking parameters; <required> prints usage bare, [optional] runs bare>
arguments: <only when taking parameters; $name substitutes in the body>
context: <fork only for self-contained runs needing no mid-process input>
---

## Inputs
<what the skill needs to start>

## Goal
<what done looks like>

## Steps
1. <step> — Success: <runnable check or artefact proving it worked>
   1a/1b. <concurrent sub-steps>
2. [HUMAN] <person-performed step> — Success: <...>
`

export function registerSkillifySkill(): void {
  registerBundledSkill({
    name: 'skillify',
    description: "Capture this session's repeatable process as a reusable skill",
    argumentHint: '[what process to capture]',
    disableModelInvocation: true,
    allowedTools: [
      'Read',
      'Write',
      'Edit',
      'Glob',
      'Grep',
      ASK_USER_QUESTION_TOOL_NAME,
      'Bash(mkdir *)',
    ],
    async getPromptForCommand(args, context) {
      const memory = await getSessionMemoryContent().catch(passedOverAs(null))
      const trimmed = args.trim()
      const descriptionLine =
        trimmed === '' ? '' : `\nThe user describes the process as: ${trimmed}`
      const memoryText =
        memory !== null
          ? memory
          : 'No session memory summary is available — derive the process from the user messages below.'
      const userTexts =
        collectUserMessages(context.messages) ||
        '(no user messages found after the last compaction)'
      const text = `Capture this session's repeatable process as a reusable skill.${descriptionLine}

<session_memory>
${memoryText}
</session_memory>

<user_messages>
${userTexts}
</user_messages>

1. Analyse the session first: extract the repeatable workflow, inputs/parameters, exact commands or invariants the model could not infer from the repo, per-step verification checks, user corrections, tools/permissions used, and any crewmates used.

2. Resolve only the genuinely open decisions strictly via ${ASK_USER_QUESTION_TOOL_NAME} (never plain-text questions; omit "needs tweaking" options since freeform is built in). Use 1–2 concise rounds for most skills (up to 3 only for complex multi-stage workflows; never pad rounds) covering what is not already clear from the session:
   - Skill name, trigger + sibling boundary (\`Use when … Not for …\`), goal, and save location (\`.mercury/skills/<name>/SKILL.md\` for the repo or \`<config-home>/skills/<name>/SKILL.md\` for personal use).
   - Steps, parameters, inline vs \`context: fork\`, confirmation gates before irreversible actions, and per-step runnable checks or gotchas.

3. Draft \`SKILL.md\` from this template using short, imperative plain English:
   - Capture only what the model cannot infer from the repo; drop generic advice, ALL-CAPS slogans, and time-sensitive dates.
   - Keep \`description\` <= 250 chars, trigger-first with a \`Not for\` boundary, and double-quoted in YAML if it contains \`: \`.
   - Offload long schemas or templates to one-level \`references/\` files with one-line when-to-read pointers, and deterministic scripts to \`scripts/\`.
   - Require a concrete \`Success:\` check or artefact on every step.
${TEMPLATE}
4. Show the complete \`SKILL.md\` (and any \`references/\` or \`scripts/\` files) in fenced blocks and confirm via ${ASK_USER_QUESTION_TOOL_NAME} before writing. Afterwards, report the saved path, invocation syntax, and that the file is directly editable.`
      return [{ type: 'text', text }]
    },
  })
}
