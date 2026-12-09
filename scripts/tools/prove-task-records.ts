#!/usr/bin/env bun
import { mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { judgeToolCases, type ToolVerdict } from '../lib/toolVerdicts.ts'

const FIX = 'the task tools are call() and mapToolResultToToolResultBlockParam in src/tools/task-create/TaskCreateTool.ts and src/tools/task-get/TaskGetTool.ts; the record is written by createTask in src/engine/task-framework/tasks.ts'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'task-records-')))
const home = join(scratch, 'home')
const config = join(home, '.mercury')
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 400)} — ${FIX}`}`)
}
const created = { subject: 'Prove creation', description: 'Keep the contract', activeForm: 'Proving creation', metadata: { priority: 2 } }
const said = (pattern: RegExp) => (verdict: ToolVerdict): boolean => verdict.asked === null && !verdict.refused && pattern.test(verdict.said)
const rejected = (verdict: ToolVerdict): boolean => verdict.refused && /extra/i.test(verdict.said)

try {
  const judged = await judgeToolCases(
    [
      {
        cases: () => [
          { label: 'TaskCreate records the task and answers with its number and subject', call: { name: 'TaskCreate', input: created }, holds: said(/^Task #1 created successfully: Prove creation/) },
          { label: 'TaskCreate refuses an input with a key the tool does not take', call: { name: 'TaskCreate', input: { ...created, subject: 'Never made', extra: true } }, holds: rejected },
        ],
      },
      {
        cases: () => [
          { label: 'TaskCreate on a second call numbers the next task', call: { name: 'TaskCreate', input: { subject: 'Depend on the first', description: 'Second task', activeForm: 'Depending' } }, holds: said(/^Task #2 created successfully: Depend on the first/) },
          { label: 'TaskGet shows the task: number, subject, status pending and description', call: { name: 'TaskGet', input: { taskId: '1' } }, holds: said(/^#1: Prove creation\nStatus: pending\nDescription: Keep the contract/) },
          { label: 'TaskGet of a task that does not exist says so', call: { name: 'TaskGet', input: { taskId: '99' } }, holds: said(/^Task not found$/) },
          { label: 'TaskGet refuses an input with a key the tool does not take', call: { name: 'TaskGet', input: { taskId: '1', extra: true } }, holds: rejected },
        ],
      },
    ],
    { env: { HOME: home, MERCURY_CONFIG_DIR: config, MERCURY_TASKS: '1' }, argv: ['--allowed-tools', 'TaskCreate', 'TaskGet'] },
  )
  for (const { item, verdict } of judged) check(item.label, item.holds(verdict), JSON.stringify(verdict))
  const stored = readdirSync(join(config, 'tasks'), { recursive: true }).map(String).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(config, 'tasks', name), 'utf8')) as Record<string, unknown>)
  const first = stored.find(task => task.subject === created.subject)
  check('the stored record of the first task holds the draft the model gave, as pending with no links', first !== undefined && first.description === created.description && first.activeForm === created.activeForm && first.status === 'pending' && JSON.stringify(first.blocks) === '[]' && JSON.stringify(first.blockedBy) === '[]' && JSON.stringify(first.metadata) === JSON.stringify(created.metadata), JSON.stringify(stored))
  check('the refused input made no task', !stored.some(task => task.subject === 'Never made'), JSON.stringify(stored.map(task => task.subject)))
} finally {
  removeScratch(scratch)
}
console.log(`task records: ${failures} failed`)
process.exit(failures ? 1 : 0)
