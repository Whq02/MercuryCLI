#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'
import { toPosixSeparators } from '../../src/platform/host-os/paths.ts'
import { selectPythonInterpreterAsync } from '../../src/integrations/ide/pythonProject.ts'
import { ropeChanges } from '../../src/integrations/lsp/ropeLane.ts'

const HINT = 'ropeRequest.py in src/integrations/lsp says whether its Python can import pip when Rope is missing, and ropeMissing in src/integrations/lsp/ropeLane.ts gives a Python without pip words and no pip command'
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'rope-without-pip-')))
const project = join(scratch, 'project')
const empty = join(scratch, 'empty')
const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:VIRTUAL_ENV|CONDA_PREFIX|MERCURY_PYTHON)$/i.test(key)))
let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

try {
  mkdirSync(project)
  mkdirSync(empty)
  writeFileSync(join(project, 'lib.py'), 'def total(a):\n    return a + 3\n')
  const maker = await withFrozenEnv(env, () => selectPythonInterpreterAsync(empty))
  if (maker.state !== 'ok' || maker.envKind === 'bundled') {
    noteProofSkip('prove-rope-refusal-without-pip', 'no Python 3 of its own on PATH to make a venv with')
  } else {
    const made = spawnSync(maker.command, ['-m', 'venv', '--without-pip', join(project, '.venv')], { encoding: 'utf8', windowsHide: true, timeout: 60_000 })
    if (made.status !== 0) {
      noteProofSkip('prove-rope-refusal-without-pip', `${maker.command} could not make a venv: ${(made.stderr || made.error?.message || '').trim().split('\n').at(-1)}`)
    } else {
      const chosen = await withFrozenEnv(env, () => selectPythonInterpreterAsync(project))
      const venv = chosen.state === 'ok' && chosen.envKind === 'project-venv' ? chosen.command : ''
      const pip = venv ? spawnSync(venv, ['-m', 'pip', '--version'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 }) : undefined
      check('Mercury runs the project venv, and that venv has no pip', !!venv && pip?.status !== 0, `Mercury chose ${JSON.stringify(chosen)}; ${venv} -m pip --version answered ${pip?.status} ${(pip?.stdout ?? '').trim()}`)
      let refusal = ''
      try {
        await withFrozenEnv(env, () => ropeChanges(project, project, { operation: 'extractVariable', file: 'lib.py', range: { start: { line: 1, character: 11 }, end: { line: 1, character: 16 } }, name: 'amount' }))
      } catch (error) {
        refusal = error instanceof Error ? error.message : String(error)
      }
      const named = /(\S+) -m pip install rope==/.exec(refusal)?.[1]
      const ran = named ? spawnSync(named, ['-m', 'pip', '--version'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 }) : undefined
      check('the refusal for a Python without pip names that Python, says it has no pip, and gives no pip command', refusal.includes(toPosixSeparators(venv)) && /has no pip/.test(refusal) && !/-m pip\b/.test(refusal), `${refusal || 'no refusal'}${ran ? ` | the command it gives answers: ${(ran.stderr || ran.stdout).trim().split('\n').at(-1)}` : ''} | ${HINT}`)
    }
  }
} finally {
  removeScratch(scratch)
}

console.log(`prove-rope-refusal-without-pip: ${checks - failures}/${checks} passed`)
process.exit(failures === 0 ? 0 : 1)
