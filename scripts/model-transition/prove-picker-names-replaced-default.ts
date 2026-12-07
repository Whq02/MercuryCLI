#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'picker-replaced-default-')))
const home = join(scratch, 'home')
mkdirSync(home, { recursive: true })
mkdirSync(join(scratch, 'daemon'), { recursive: true })
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_DAEMON_DIR = join(scratch, 'daemon')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY = 'sk-ant-picker-default-proof'
delete process.env.MERCURY_HOME
delete process.env.MERCURY_MODEL

let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail: string, fixWhere: string): void {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail} — ${fixWhere}` : ''}`)
}
function section(title: string): void {
  console.log(`\n${'─'.repeat(76)}\n${title}\n${'─'.repeat(76)}`)
}

const OPUS = 'claude-opus-5-5'
const SONNET = 'claude-sonnet-5-5'
const HAIKU = 'claude-haiku-5-5'
const CLOCK = String.raw`\d{2}:\d{2} \S+`

const factories = await import('../../src/engine/message-shapes/factories.js')
const { persistModelChoice } = await import('../../src/commands/model/persistModelChoice.js')
const { resetSettingsCache } = await import('../../src/platform/settings/settingsCache.js')
const { applyOnSeat } = await import('../../src/commands/model/picker/apply.js')
const { bindSeatVerbs } = await import('../../src/daemon/runner/boot/bindSeatVerbs.js')
const { enableConfigs } = await import('../../src/platform/settings/config.js')
const { setSessionPersistenceDisabled } = await import('../../src/boot/process-state/processState.js')
const { startControlServer } = await import('../../src/daemon/control/controlServer.js')
const { controlFrame } = await import('../../src/engine/connector/daemon/controlCarrier.js')
enableConfigs()
setSessionPersistenceDisabled(true)

const settingsPath = join(home, 'settings.json')
function writeSettings(model?: string): void {
  writeFileSync(settingsPath, JSON.stringify(model === undefined ? {} : { engine: { model } }))
  resetSettingsCache()
}

try {
  section('§1 modelSwitchStdoutText names the replaced default when it differs from the session model')
  {
    const fix = 'update ModelSwitchFacts and modelSwitchStdoutText in src/engine/message-shapes/factories.ts'
    const factsDiff = {
      previousModel: SONNET,
      previousDisplay: 'Sonnet 5.5',
      savedAsDefault: true,
      replacedDefaultModel: OPUS,
      replacedDefaultDisplay: 'Opus 5.5',
      model: HAIKU,
    } as Parameters<typeof factories.modelSwitchStdoutText>[1]
    const gotDiff = factories.modelSwitchStdoutText('Haiku 5.5', factsDiff)
    const wantDiff = `Model now: Haiku 5.5 · saved as your default for new sessions (it was Opus 5.5) — /model ${SONNET} switches this session back to Sonnet 5.5`
    check('replaced default differs from previous session model (no clock)', gotDiff === wantDiff, `got=${JSON.stringify(gotDiff)}`, fix)

    const gotDiffClock = factories.modelSwitchStdoutText('Haiku 5.5', { ...factsDiff!, at: '00:57 GMT' } as Parameters<typeof factories.modelSwitchStdoutText>[1])
    const wantDiffClock = `Model now: Haiku 5.5 · 00:57 GMT · saved as your default for new sessions (it was Opus 5.5) — /model ${SONNET} switches this session back to Sonnet 5.5`
    check('replaced default differs from previous session model (with clock)', gotDiffClock === wantDiffClock, `got=${JSON.stringify(gotDiffClock)}`, fix)

    const trail = factories.createModelSwitchBreadcrumbs(HAIKU, 'Haiku 5.5', factsDiff)
    check('createModelSwitchBreadcrumbs carries the ruled line on the virtual stdout row', trail.length === 3 && trail[2]!.isVirtual === true && String(trail[2]!.message.content) === `<local-command-stdout>${wantDiff}</local-command-stdout>`, `got=${JSON.stringify(trail[2]?.message.content)}`, fix)

    const sameLine = `Model now: Haiku 5.5 · saved as your default for new sessions — /model ${SONNET} switches back to Sonnet 5.5`
    const gotSame = factories.modelSwitchStdoutText('Haiku 5.5', {
      previousModel: SONNET,
      previousDisplay: 'Sonnet 5.5',
      savedAsDefault: true,
      replacedDefaultModel: SONNET,
      replacedDefaultDisplay: 'Sonnet 5.5',
      model: HAIKU,
    } as Parameters<typeof factories.modelSwitchStdoutText>[1])
    check('replaced default equals previous session model ⇒ unchanged byte for byte', gotSame === sameLine, `got=${JSON.stringify(gotSame)}`, fix)

    const gotNone = factories.modelSwitchStdoutText('Haiku 5.5', {
      previousModel: SONNET,
      previousDisplay: 'Sonnet 5.5',
      savedAsDefault: true,
      model: HAIKU,
    })
    check('no prior saved default ⇒ unchanged byte for byte', gotNone === sameLine, `got=${JSON.stringify(gotNone)}`, fix)

    const gotAlreadyDefault = factories.modelSwitchStdoutText('Haiku 5.5', {
      previousModel: SONNET,
      previousDisplay: 'Sonnet 5.5',
      savedAsDefault: true,
      replacedDefaultModel: HAIKU,
      replacedDefaultDisplay: 'Haiku 5.5',
      model: HAIKU,
    } as Parameters<typeof factories.modelSwitchStdoutText>[1])
    check('pick already was the saved default ⇒ unchanged byte for byte', gotAlreadyDefault === sameLine, `got=${JSON.stringify(gotAlreadyDefault)}`, fix)

    const chatOnlyLine = `Model now: Haiku 5.5 · for this chat only — /model ${SONNET} switches back to Sonnet 5.5`
    const gotChatOnly = factories.modelSwitchStdoutText('Haiku 5.5', {
      previousModel: SONNET,
      previousDisplay: 'Sonnet 5.5',
      savedAsDefault: false,
      replacedDefaultModel: OPUS,
      replacedDefaultDisplay: 'Opus 5.5',
      model: HAIKU,
    } as Parameters<typeof factories.modelSwitchStdoutText>[1])
    check('chat-only switch never claims a replaced default ⇒ unchanged byte for byte', gotChatOnly === chatOnlyLine, `got=${JSON.stringify(gotChatOnly)}`, fix)

    const gotFromPlaceholder = factories.modelSwitchStdoutText('Haiku 5.5', {
      previousModel: 'choose-a-model',
      previousDisplay: 'choose a model',
      savedAsDefault: true,
      model: HAIKU,
    })
    check('switching from choose-a-model omits the unusable /model choose-a-model switch-back', gotFromPlaceholder === 'Model now: Haiku 5.5 · saved as your default for new sessions', `got=${JSON.stringify(gotFromPlaceholder)}`, fix)
  }

  section('§2 persistModelChoice reports the replaced saved default')
  {
    const fix = 'return replacedDefault from persistModelChoice in src/commands/model/persistModelChoice.ts'
    writeSettings(OPUS)
    const c1 = persistModelChoice(HAIKU) as { outcome: string; replacedDefault?: string | null }
    check('overwriting Opus 5.5 with Haiku 5.5 reports replacedDefault claude-opus-5-5', c1.outcome === 'saved' && c1.replacedDefault === OPUS, JSON.stringify(c1), fix)

    writeSettings('opus55')
    const c2 = persistModelChoice(HAIKU) as { outcome: string; replacedDefault?: string | null }
    check('overwriting alias opus55 normalizes replacedDefault to claude-opus-5-5', c2.outcome === 'saved' && c2.replacedDefault === OPUS, JSON.stringify(c2), fix)

    writeSettings(HAIKU)
    const c3 = persistModelChoice(HAIKU) as { outcome: string; replacedDefault?: string | null }
    check('picking the model already saved as default reports replacedDefault null', c3.outcome === 'saved' && c3.replacedDefault === null, JSON.stringify(c3), fix)

    writeSettings(undefined)
    const c4 = persistModelChoice(HAIKU) as { outcome: string; replacedDefault?: string | null }
    check('writing a first default when none was saved reports replacedDefault null', c4.outcome === 'saved' && c4.replacedDefault === null, JSON.stringify(c4), fix)
  }

  section('§3 picker applyOnSeat → setModel → bindSeatVerbs end-to-end')
  {
    const fix = 'forward choice.replacedDefault from src/commands/model/picker/apply.ts through setModel and bindSeatVerbs (src/daemon/runner/boot/bindSeatVerbs.ts)'
    async function runPickerPick(savedBefore: string, sessionModel: string, picked: string): Promise<{ forwarded: string | undefined; row: string }> {
      writeSettings(savedBefore)
      let forwarded: string | undefined
      const rows: string[] = []
      const ports = {
        enqueueRow: (row: { text?: string }) => { if (typeof row.text === 'string') rows.push(row.text) },
        live: { activeModel: sessionModel },
        liveScope: () => ({ sessionId: '00000000-0000-4000-8000-000000000010' }),
        messages: [],
        modelInfos: [
          { value: OPUS, display_name: 'Opus 5.5' },
          { value: SONNET, display_name: 'Sonnet 5.5' },
          { value: HAIKU, display_name: 'Haiku 5.5' },
        ],
        setAppState: () => {},
      }
      const seatVerbs = (await bindSeatVerbs.run(ports as never)) as { applySeatModel: (model: string, words?: string, replacedDefault?: string) => Promise<void> }
      const done = new Promise<void>(resolve => {
        const focused = {
          modelFacts: () => ({ effective: sessionModel, main: sessionModel, setting: sessionModel, sessionPin: sessionModel, pendingSwitch: null }),
          records: () => [],
          setModel: async (setting: string | null, words?: string, replacedDefault?: string) => {
            forwarded = replacedDefault
            resetSettingsCache()
            await seatVerbs.applySeatModel(String(setting), words, replacedDefault)
            return { state: 'applied' as const }
          },
        }
        applyOnSeat(
          {
            onDone: () => resolve(),
            labelOf: () => 'Haiku 5.5',
            flipDoorNote: () => '',
          } as never,
          focused as never,
          picked,
          picked,
          { kind: 'model' } as never,
        )
      })
      await done
      return { forwarded, row: rows[0] ?? '' }
    }

    const thirdDefault = await runPickerPick(OPUS, SONNET, HAIKU)
    check('picker forwards replacedDefault claude-opus-5-5 to focused.setModel', thirdDefault.forwarded === OPUS, `forwarded=${JSON.stringify(thirdDefault.forwarded)}`, fix)
    const wantThirdRe = new RegExp(`^<local-command-stdout>Model now: Haiku 5\\.5 · ${CLOCK} · saved as your default for new sessions \\(it was Opus 5\\.5\\) — /model ${SONNET} switches this session back to Sonnet 5\\.5</local-command-stdout>$`)
    check('runner breadcrumb names replaced default (it was Opus 5.5) and says switches this session back to Sonnet 5.5', wantThirdRe.test(thirdDefault.row), `row=${JSON.stringify(thirdDefault.row)}`, fix)

    const sameDefault = await runPickerPick(SONNET, SONNET, HAIKU)
    const wantSameRe = new RegExp(`^<local-command-stdout>Model now: Haiku 5\\.5 · ${CLOCK} · saved as your default for new sessions — /model ${SONNET} switches back to Sonnet 5\\.5</local-command-stdout>$`)
    check('when replaced default IS the session model, runner breadcrumb is unchanged byte for byte', wantSameRe.test(sameDefault.row), `row=${JSON.stringify(sameDefault.row)}`, fix)
  }

  section('§4 a model id as long as a Windows GGUF path crosses the daemon whole, and the line says what /model saved')
  {
    const fix = 'carry model, words and replacedDefault whole in answerSessionControl and refuse one past the bound in readSessionControl (src/daemon/control/controlServer.ts)'
    delete process.env.MERCURY_MODEL
    const GGUF = String.raw`local/C:\Users\someone\.cache\huggingface\hub\models--unsloth--Qwen3.5-2B-GGUF\snapshots\f6d5376be1edb4d416d56da11e5397a961aca8ae\Qwen3.5-2B-Q4_K_M.gguf`
    const KEY = 'picker-default-key'
    const rows: string[] = []
    const seen: Array<{ model?: string; words?: string; replacedDefault?: string }> = []
    const live = { activeModel: SONNET as string }
    const seatVerbs = (await bindSeatVerbs.run({
      enqueueRow: (row: { text?: string }) => { if (typeof row.text === 'string') rows.push(row.text) },
      live,
      liveScope: () => ({ sessionId: '00000000-0000-4000-8000-000000000011' }),
      messages: [],
      modelInfos: [
        { value: OPUS, display_name: 'Opus 5.5' },
        { value: SONNET, display_name: 'Sonnet 5.5' },
        { value: HAIKU, display_name: 'Haiku 5.5' },
      ],
      setAppState: () => {},
    } as never)) as { applySeatModel: (model: string, words?: string, replacedDefault?: string) => Promise<void> }
    const socketPath = join(scratch, 'daemon', 'proof.sock')
    const handle = await startControlServer({
      roster: { has: () => ({ present: true, alive: true, ready: true }) },
      breaker: { shouldSuppressFire: () => false },
      dir: join(scratch, 'daemon'),
      startedAt: Date.now(),
      maxInflight: 1,
      controlKey: KEY,
      isReady: () => true,
      onShutdown: () => ({ reaped: 0, workers: [] }),
      concourseControl: async (req: { model?: string; words?: string; replacedDefault?: string }) => {
        seen.push({ model: req.model, words: req.words, replacedDefault: req.replacedDefault })
        resetSettingsCache()
        await seatVerbs.applySeatModel(String(req.model), req.words, req.replacedDefault)
        return { outcome: 'applied' as const }
      },
    } as never, { socketPath })
    const send = (fields: Record<string, unknown>): Promise<Record<string, unknown>> => new Promise(resolve => {
      const c = net.createConnection(socketPath)
      let text = ''
      c.on('connect', () => c.write(`${JSON.stringify({ ...controlFrame('setModel', '00000000-0000-4000-8000-000000000011', fields), proto: 3, auth: KEY })}\n`))
      c.on('data', b => {
        text += b.toString('utf8')
        const nl = text.indexOf('\n')
        if (nl < 0) return
        c.destroy()
        resolve(JSON.parse(text.slice(0, nl)) as Record<string, unknown>)
      })
      c.on('error', error => resolve({ ok: false, error: String(error) }))
    })
    try {
      writeSettings(OPUS)
      const choice = persistModelChoice(GGUF)
      check(`/model on the ${GGUF.length}-character path saves it whole as the default`, choice.outcome === 'saved' && choice.replacedDefault === OPUS, JSON.stringify(choice), 'src/commands/model/persistModelChoice.ts')
      const reply = await send({ model: GGUF, words: GGUF, replacedDefault: OPUS })
      check('the daemon answers the switch', reply.ok === true, JSON.stringify(reply), fix)
      check('the model id reaches the session whole, not cut', seen.at(-1)?.model === GGUF && live.activeModel === GGUF, `seen=${JSON.stringify(seen.at(-1)?.model)} · live=${JSON.stringify(live.activeModel)}`, fix)
      check('the typed words reach the session whole', seen.at(-1)?.words === GGUF, JSON.stringify(seen.at(-1)?.words), fix)
      const row = rows.at(-1) ?? ''
      check('the line says what /model did: saved as your default for new sessions (it was Opus 5.5), never "for this chat only"', row.includes(' · saved as your default for new sessions (it was Opus 5.5) — ') && !row.includes('for this chat only'), JSON.stringify(row), fix)

      const back = persistModelChoice(HAIKU)
      const replacedReply = await send({ model: HAIKU, replacedDefault: back.replacedDefault ?? undefined })
      check('a replaced default that is the long path reaches the session whole', replacedReply.ok === true && back.replacedDefault === GGUF && seen.at(-1)?.replacedDefault === GGUF, `choice=${JSON.stringify(back.replacedDefault)} · seen=${JSON.stringify(seen.at(-1)?.replacedDefault)}`, fix)

      const atBound = `local/${'m'.repeat(8192 - 'local/'.length)}`
      const boundReply = await send({ model: atBound })
      check('an id of exactly 8192 characters crosses whole', boundReply.ok === true && seen.at(-1)?.model === atBound, `${JSON.stringify(boundReply)} · seen ${seen.at(-1)?.model?.length}`, fix)
      for (const [field, words] of [['model', 'the model id'], ['words', 'the typed model'], ['replacedDefault', 'the replaced default']] as const) {
        const before = seen.length
        const past = await send({ model: HAIKU, [field]: `${atBound}x` })
        check(`${field} of 8193 characters is refused at the daemon's door in words that say so, and nothing reaches the session`, past.ok === false && past.error === `${words} is 8193 characters, longer than the 8192 a model id may be` && seen.length === before, `${JSON.stringify(past)} · handler calls ${seen.length - before}`, fix)
      }
    } finally {
      await handle.close()
    }
  }
} finally {
  removeScratch(scratch)
}

console.log(`\nprove-picker-names-replaced-default: ${checks - failures}/${checks} PASS`)
process.exit(failures === 0 ? 0 : 1)
