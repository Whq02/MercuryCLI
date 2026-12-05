#!/usr/bin/env bun
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSplashCore } from '../../assets/splash/splash-core.mjs'
import {
  loginsMenuModelOf,
  loginsSortedArms,
  type LoginsFlowPaneV1,
  type LoginsScreenFactsV1,
} from '../../src/screen/boot-face/BootLoginsScreen.js'
import type { AnthropicLoginSnapshot } from '../../src/screen/widgets/faces/anthropicLoginModel.js'
import type { AccountSlot, FamilySlotGroup } from '../../src/models/roads/accountSlots.js'
import type { ProviderId, ProviderUsability } from '../../src/models/roads/providerUsability.js'
import type { ProviderFamilyPresence } from '../../src/models/roads/providerUsage.js'

const STILLS_DIR = join(import.meta.dir, 'fixtures', 'face-logins')

const core = createSplashCore({ nocolor: true, truecolor: false, accent: 'crimson' })

const STILL_ENVIRONMENT = {
  model: 'Opus 5',
  critter: 'Octopus',
  critterHue: '#B07BE0',
  dirBase: 'orchard-src',
  dirTail: '',
}

const presence = (
  id: string,
  over: Partial<ProviderFamilyPresence & { expired?: boolean }> = {},
): ProviderFamilyPresence => ({ id, available: true, credentialed: false, ...over }) as ProviderFamilyPresence

const slot = (over: Partial<AccountSlot> & { family: string; id: string; kind: AccountSlot['kind'] }): AccountSlot => ({
  name: over.id,
  kindLabel: over.kind,
  identity: '',
  active: false,
  envPinned: false,
  signedIn: false,
  removal: { route: 'owner', note: 'fixture' },
  ...over,
})

const usable = (provider: ProviderId, over: Partial<ProviderUsability> = {}): ProviderUsability => ({
  provider,
  credential: 'none',
  limit: 'unknown',
  usable: false,
  blockers: ['no credential for this family'],
  ...over,
})

export function mixedFacts(): LoginsScreenFactsV1 {
  const groups: FamilySlotGroup[] = [
    {
      family: presence('anthropic', { credentialed: true, credentialLabel: 'Claude subscription (pro)' }),
      slots: [
        slot({ family: 'anthropic', id: 'anthropic:scope-personal', kind: 'oauth', name: 'personal', kindLabel: 'claude.ai sign-in', identity: 'op@example.com', active: true, signedIn: true }),
        slot({ family: 'anthropic', id: 'anthropic:api-key', kind: 'api-key', kindLabel: 'API key', identity: '' }),
      ],
    },
    {
      family: presence('openai', { credentialed: true, credentialLabel: 'ChatGPT subscription' }),
      slots: [slot({ family: 'openai', id: 'openai:chatgpt', kind: 'subscription', kindLabel: 'ChatGPT sign-in', identity: 'op@example.com', signedIn: true })],
    },
    { family: presence('openrouter'), slots: [] },
    { family: presence('gemini'), slots: [] },
    {
      family: presence('huggingface', { credentialed: true, credentialLabel: 'Hub token' }),
      slots: [slot({ family: 'huggingface', id: 'huggingface:token', kind: 'api-key', kindLabel: 'Hub token', identity: 'keyed-op …k9f2', signedIn: true })],
    },
    {
      family: presence('moonshot', { credentialed: true, credentialLabel: 'Kimi sign-in' }),
      slots: [slot({ family: 'moonshot', id: 'moonshot:oauth', kind: 'oauth', kindLabel: 'Kimi sign-in', identity: 'kimi.ai (global)', signedIn: true })],
    },
    { family: presence('zai'), slots: [] },
    { family: presence('deepseek'), slots: [] },
    { family: presence('xai'), slots: [] },
    { family: presence('meta'), slots: [] },
    { family: presence('mistral'), slots: [] },
    { family: presence('nous'), slots: [] },
    { family: presence('zen'), slots: [] },
    { family: presence('minimax'), slots: [] },
    { family: presence('together'), slots: [] },
    { family: presence('cohere'), slots: [] },
    { family: presence('groq'), slots: [] },
    { family: presence('melious'), slots: [] },
    { family: presence('orcarouter'), slots: [] },
    { family: presence('cerebras'), slots: [] },
    { family: presence('fireworks'), slots: [] },
    { family: presence('qwen'), slots: [] },
    { family: presence('devin'), slots: [] },
    { family: presence('bedrock'), slots: [] },
  ]
  const usability: Record<ProviderId, ProviderUsability> = {
    anthropic: usable('anthropic', { credential: 'oauth', limit: 'allowed', usable: true, blockers: [] }),
    openai: usable('openai', { credential: 'oauth', limit: 'unknown', usable: true, blockers: [] }),
    openrouter: usable('openrouter'),
    gemini: usable('gemini', { blockers: ['no Gemini credential — sign in with a Google OAuth client or paste an API key'] }),
    huggingface: usable('huggingface', { credential: 'api-key', limit: 'unknown', usable: true, blockers: [] }),
    moonshot: usable('moonshot', { credential: 'oauth', limit: 'rejected', usable: true, blockers: [] }),
    deepseek: usable('deepseek'),
    xai: usable('xai'),
    meta: usable('meta'),
    mistral: usable('mistral'),
    zai: usable('zai'),
    'openai-compat': usable('openai-compat'),
    local: usable('local'),
    nous: usable('nous'),
    zen: usable('zen'),
    minimax: usable('minimax'),
    together: usable('together'),
    cohere: usable('cohere'),
    groq: usable('groq'),
    melious: usable('melious'),
    orcarouter: usable('orcarouter'),
    cerebras: usable('cerebras'),
    fireworks: usable('fireworks'),
    qwen: usable('qwen'),
    devin: usable('devin'),
    bedrock: usable('bedrock'),
  }
  return { groups, usability }
}

export function expiredFacts(): LoginsScreenFactsV1 {
  const base = mixedFacts()
  const anthropic = base.groups.find(g => g.family.id === 'anthropic')!
  anthropic.family = presence('anthropic', { credentialed: true, credentialLabel: 'Claude subscription (pro)', expired: true })
  anthropic.slots = anthropic.slots.map(s => (s.id === 'anthropic:scope-personal' ? { ...s, signedIn: false, expired: true } : s))
  base.usability.anthropic = usable('anthropic', {
    credential: 'oauth',
    limit: 'allowed',
    usable: false,
    blockers: ['the claude.ai sign-in has expired — /logins re-authenticates it'],
  })
  return base
}

export function signedOutFacts(): LoginsScreenFactsV1 {
  const mixed = mixedFacts()
  return {
    groups: mixed.groups.map(g => ({ family: presence(g.family.id as string), slots: [] })),
    usability: Object.fromEntries(
      Object.entries(mixed.usability).map(([id]) => [id, usable(id as ProviderId)]),
    ) as Record<ProviderId, ProviderUsability>,
  }
}

export function composeLogins(
  cols: number,
  rows: number,
  opts: { facts?: LoginsScreenFactsV1; sel?: number; flow?: LoginsFlowPaneV1 } = {},
): string[] {
  const facts = opts.facts ?? mixedFacts()
  const arms = loginsSortedArms(facts)
  const sel = Math.min(opts.sel ?? 0, arms.length - 1)
  const m = loginsMenuModelOf(facts, {
    selIdx: sel,
    environment: STILL_ENVIRONMENT,
    width: cols,
    ...(opts.flow !== undefined ? { flow: opts.flow } : {}),
  })
  const menu = core.composeBootMenu(cols, rows, m) as { lines: string[] }
  const { placed } = core.placeBlock(menu.lines, rows) as { placed: string[] }
  return placed
}

const FLOW_WAITING_SNAP: AnthropicLoginSnapshot = {
  flow: { name: 'waiting', url: 'https://console.example.test/authorize?code=elided', loginWithClaudeAi: true, forcedMethod: null },
  pastePromptUp: true,
  noCodeYet: false,
  browserOpened: null,
  copied: false,
  shadowWarning: null,
  accountLabel: null,
}
const FLOW_SUCCESS_SNAP: AnthropicLoginSnapshot = {
  flow: { name: 'success' },
  pastePromptUp: false,
  noCodeYet: false,
  browserOpened: null,
  copied: false,
  shadowWarning: 'ANTHROPIC_AUTH_TOKEN is set and will shadow this sign-in for this session.',
  accountLabel: 'op@example.com',
}

export const STILLS: ReadonlyArray<{ id: string; compose: () => string[] }> = [
  { id: 'logins-120x40-key-gemini', compose: () => composeLogins(120, 40, { sel: 5, flow: { kind: 'key', leg: 'gemini-key', note: null, draftLen: 0, storing: false, opened: 'opened' } }) },
  { id: 'logins-120x40-pick-xai', compose: () => composeLogins(120, 40, { sel: 8, flow: { kind: 'pick', pick: 'xai', pickSel: 0 } }) },
  { id: 'logins-80x24-pick-xai', compose: () => composeLogins(80, 24, { sel: 8, flow: { kind: 'pick', pick: 'xai', pickSel: 0 } }) },
  { id: 'logins-120x40-device-xai', compose: () => composeLogins(120, 40, { sel: 8, flow: { kind: 'device', nowMs: 0, device: { family: 'xai', phase: 'waiting', userCode: 'GROK-TEST', verificationUri: 'https://accounts.x.ai/device', expiresAtMs: 300000, polls: 1, copied: false } } }) },
  { id: 'logins-120x40-key-xai', compose: () => composeLogins(120, 40, { sel: 8, flow: { kind: 'key', leg: 'xai', note: null, draftLen: 0, storing: false, page: 'asked' } }) },
  { id: 'logins-120x40-key-xai-management', compose: () => composeLogins(120, 40, { sel: 8, flow: { kind: 'key', leg: 'xai-management', note: null, draftLen: 0, storing: false, page: 'asked' } }) },
  { id: 'logins-80x24-key-xai-management', compose: () => composeLogins(80, 24, { sel: 8, flow: { kind: 'key', leg: 'xai-management', note: null, draftLen: 0, storing: false, page: 'asked' } }) },
  { id: 'logins-120x40-key-mistral', compose: () => composeLogins(120, 40, { sel: 10, flow: { kind: 'key', leg: 'mistral', note: null, draftLen: 0, storing: false, page: 'asked' } }) },
  { id: 'logins-120x40-key-mistral-admin', compose: () => composeLogins(120, 40, { sel: 10, flow: { kind: 'key', leg: 'mistral-admin', note: null, draftLen: 0, storing: false, page: 'asked' } }) },
  { id: 'logins-80x24-key-mistral-admin', compose: () => composeLogins(80, 24, { sel: 10, flow: { kind: 'key', leg: 'mistral-admin', note: null, draftLen: 0, storing: false, page: 'asked' } }) },
  { id: 'logins-120x40', compose: () => composeLogins(120, 40, { sel: 0 }) },
  { id: 'logins-80x24', compose: () => composeLogins(80, 24, { sel: 0 }) },
  { id: 'logins-64x12', compose: () => composeLogins(64, 12, { sel: 0 }) },
  { id: 'logins-120x40-window', compose: () => composeLogins(120, 40, { sel: 3 }) },
  { id: 'logins-120x40-expired', compose: () => composeLogins(120, 40, { facts: expiredFacts(), sel: 3 }) },
  { id: 'logins-120x40-signedout', compose: () => composeLogins(120, 40, { facts: signedOutFacts(), sel: 0 }) },
  { id: 'logins-120x40-flow-waiting', compose: () => composeLogins(120, 40, { sel: 1, flow: { kind: 'anthropic', snap: FLOW_WAITING_SNAP, draftLen: 6 } }) },
  { id: 'logins-120x40-flow-success', compose: () => composeLogins(120, 40, { sel: 1, flow: { kind: 'anthropic', snap: FLOW_SUCCESS_SNAP, draftLen: 0 } }) },
  { id: 'logins-120x40-pick-openai', compose: () => composeLogins(120, 40, { sel: 0, flow: { kind: 'pick', pick: 'openai', pickSel: 0 } }) },
  { id: 'logins-120x40-pick-anthropic', compose: () => composeLogins(120, 40, { sel: 1, flow: { kind: 'pick', pick: 'anthropic', pickSel: 0 } }) },
  {
    id: 'logins-120x40-key-note',
    compose: () =>
      composeLogins(120, 40, {
        sel: 6,
        flow: {
          kind: 'key',
          leg: 'zai-coding',
          note: 'That is an Anthropic API key (sk-ant-…) — this step stores a GLM Coding Plan key.',
          draftLen: 9,
          storing: false,
        },
      }),
  },
  {
    id: 'logins-120x40-device-wait',
    compose: () =>
      composeLogins(120, 40, {
        sel: 3,
        flow: {
          kind: 'device',
          device: {
            family: 'moonshot',
            regionWords: 'Global — kimi.ai',
            phase: 'waiting',
            userCode: 'ABCD-1234',
            verificationUri: 'https://auth.kimi.ai/activate?user_code=ABCD-1234',
            expiresAtMs: Date.parse('2026-08-29T12:05:00Z'),
            polls: 3,
            note: 'the Kimi host did not answer (socket hangup) — still trying until the code expires',
            copied: false,
          },
          nowMs: Date.parse('2026-08-29T12:00:00Z'),
        },
      }),
  },
  {
    id: 'logins-120x40-handles-wait',
    compose: () =>
      composeLogins(120, 40, {
        sel: 0,
        flow: {
          kind: 'handles',
          handles: { leg: 'openai-browser', phase: 'waiting', authorizeUrl: 'https://auth.openai.example/authorize?request=elided', copied: false },
          draftLen: 0,
        },
      }),
  },
  {
    id: 'logins-120x40-client-secret',
    compose: () =>
      composeLogins(120, 40, {
        sel: 5,
        flow: {
          kind: 'client',
          client: { step: 5, from: 'walk', field: 'secret', clientId: 'my-client.apps.example', note: null },
          draftLen: 6,
          draft: '••••••',
        },
      }),
  },
  {
    id: 'logins-120x40-guide-step3',
    compose: () =>
      composeLogins(120, 40, {
        sel: 5,
        flow: {
          kind: 'client',
          client: { step: 3, from: 'walk', field: 'id', clientId: '', note: null, opened: 'opened' },
          draftLen: 0,
          draft: '',
        },
      }),
  },
  {
    id: 'logins-120x40-receipt',
    compose: () =>
      composeLogins(120, 40, {
        sel: 6,
        flow: {
          kind: 'receipt',
          receipt:
            'GLM Coding Plan key stored (auth-scoped, mode 600). Requests ride api.z.ai/api/coding/paas/v4 (the Coding Plan base); the GLM rows join /model; 2 GLM models listed for the key.',
          ok: true,
        },
      }),
  },
]


import {
  resumeDetailLines,
  resumeEntryOf,
  resumeLegendOf,
  resumeProjectDetailLines,
  resumeProjectEntryOf,
  resumeStatusLine,
  resumeSummaryRows,
  type ResumeEntry,
} from '../../src/screen/boot-face/BootResumeScreen.js'
import { RESUME_FIXTURE_LOGS, resumeModelOf } from './face-door-stills.ts'
import { isProjectSession } from '../../src/screen/session-chooser/sessionFilter.js'
import type { BootProjectFact } from '../../src/screen/boot-face/bootCardFacts.js'

const MIN = 60_000

export const MERGED_FIXTURE_PROJECTS: ReadonlyArray<BootProjectFact & { running?: number }> = [
  {
    dir: '/repo/orchard-src',
    base: 'orchard-src',
    ageMs: 2 * MIN,
    sessionId: 'a1',
    transcriptPath: '/store/a1.jsonl',
    firstChatAt: 1,
    firstSessionId: 'a1',
    running: 2,
  },
  {
    dir: '/repo/moodle',
    base: 'moodle',
    ageMs: 26 * 60 * MIN,
    sessionId: 'b1',
    transcriptPath: '/store/b1.jsonl',
    firstChatAt: 1,
    firstSessionId: 'b1',
  },
]

export function composeMerged(
  cols: number,
  rows: number,
  opts: { sel?: number; filterDir?: string } = {},
): string[] {
  const model = resumeModelOf('all')
  const flat = opts.filterDir !== undefined ? model.flat.filter(f => isProjectSession(f.row.log, opts.filterDir!)) : model.flat
  const projects = MERGED_FIXTURE_PROJECTS
  const entries: ResumeEntry[] = [
    ...flat.map(resumeEntryOf),
    ...projects.map(resumeProjectEntryOf),
  ]
  const selectable = flat.length + projects.length
  const sel = Math.min(opts.sel ?? 0, selectable - 1)
  const filterBase = opts.filterDir !== undefined ? projects.find(p => p.dir === opts.filterDir)?.base : undefined
  const m = {
    entries,
    selIdx: sel,
    title: 'sessions · projects',
    summaryRows: resumeSummaryRows({ scope: 'all', count: flat.length, elsewhereCount: 0, pendingMore: 0, projectsCount: projects.length }),
    environment: STILL_ENVIRONMENT,
    statusRight: resumeStatusLine({ loading: false, count: flat.length, scope: 'all', pendingMore: 0, ...(filterBase !== undefined ? { filterBase } : {}) }),
    legend: resumeLegendOf('all', selectable > 0, true),
    detailOverride:
      sel < flat.length
        ? resumeDetailLines(flat[sel]!)
        : resumeProjectDetailLines(projects[sel - flat.length]!),
  }
  const menu = core.composeBootMenu(cols, rows, m) as { lines: string[] }
  const { placed } = core.placeBlock(menu.lines, rows) as { placed: string[] }
  return placed
}

void RESUME_FIXTURE_LOGS

export const MERGED_STILLS: ReadonlyArray<{ id: string; compose: () => string[] }> = [
  { id: 'merged-120x40', compose: () => composeMerged(120, 40, { sel: 1 }) },
  { id: 'merged-64x12', compose: () => composeMerged(64, 12, { sel: 1 }) },
  { id: 'merged-120x40-filtered', compose: () => composeMerged(120, 40, { sel: 99, filterDir: '/repo/moodle' }) },
]

function stillPath(id: string): string {
  return join(STILLS_DIR, `${id}.txt`)
}

export function readStill(id: string): string | null {
  try {
    return readFileSync(stillPath(id), 'utf8')
  } catch {
    return null
  }
}

export function renderStill(lines: string[]): string {
  return lines.map(l => l.replace(/\s+$/, '')).join('\n') + '\n'
}

if (import.meta.main && process.argv.includes('--write')) {
  mkdirSync(STILLS_DIR, { recursive: true })
  for (const still of [...STILLS, ...MERGED_STILLS]) {
    writeFileSync(stillPath(still.id), renderStill(still.compose()))
    console.log(`wrote ${stillPath(still.id)}`)
  }
}
