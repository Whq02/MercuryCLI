import type { AnthropicLoginSnapshot } from '../../widgets/faces/anthropicLoginModel.js';
import { GEMINI_CLIENT_STORED_UNVERIFIED_NOTE } from '../../../models/roads/gemini/geminiAccounts.js';
import { geminiGuidePaneLines, geminiGuideStep, type GeminiGuideOpenState, type GeminiPlanGate, GEMINI_AI_PLAN_LEG_DETAIL, GEMINI_AI_PLAN_LEG_TITLE, GEMINI_PLAN_LEG_DETAIL, GEMINI_PLAN_LEG_TITLE } from '../../../models/sign-in/gemini-connect/geminiConnectGuide.js';
import { wrapPlain } from '../BootHealthScreen.js';
import { META_LOGIN_FAMILY_LABEL } from '../../../models/sign-in/flow-cards/loginFamilyRows.js';
import { DEVIN_HEADLESS_WORDS } from '../../../models/roads/devin/devinLogin.js';
import { clampText, DETAIL_W } from './facts.js';
import { receiptPaneLines, signedInStatusWayOut, maskedDraftLine, anthropicFlowLegendOf, anthropicFlowStatusOf, anthropicFlowPaneLines, wrapHard } from './anthropicLines.js';
import { keyPromptPaneLines, type FaceKeyLegId, type KeyPageAsk, type LoginsPickId, keyLegTitle, loginsPickPaneLines } from './pickLines.js';
import { ENDPOINT_ACTION_ROWS, ENDPOINT_REMOVE_ROWS, UNNAMED_CONFIRM_ROWS, addEndpointHeading, addEndpointInfoLines, addEndpointPrompt, endpointRemoveLine, hostAddressRows, hostCardLines, hostCardPicksAddress, hostCardPrompt, type AddEndpointState, type HostCardState } from '../../../models/sign-in/flow-cards/compatCardWords.js';
import { keyHostById } from '../../../models/hosts/keyHost.js';
import { ADD_ENDPOINT_TITLE, hostRowLabel } from '../../../models/sign-in/flow-cards/loginFamilyRows.js';
import { signInCardLegend, signInCardLines, type SignInCard, type SignInCardView } from '../../../models/sign-in/slot/card.js';

export type FaceDeviceFamily = 'moonshot' | 'huggingface' | 'xai' | 'nous' | 'orcarouter' | 'meta';

export interface DeviceWaitStateV1 {
  family: FaceDeviceFamily;
  regionWords?: string;
  phase: 'starting' | 'waiting' | 'finishing';
  userCode?: string;
  verificationUri?: string;
  expiresAtMs?: number;
  polls: number;
  note?: string;
  copied: boolean;
  copyNote?: string | null;
}

export function deviceFamilyWords(family: FaceDeviceFamily, regionWords?: string): string {
  if (family === 'xai') return 'Grok (device code)';
  if (family === 'nous') return 'Nous Portal (browser approval)';
  if (family === 'orcarouter') return 'OrcaRouter (device code)';
  if (family === 'meta') return 'Meta (device code)';
  return family === 'moonshot'
    ? `Kimi (device code${regionWords !== undefined ? ` · ${regionWords}` : ''})`
    : 'Hugging Face (device code)';
}

function expiryWords(expiresAtMs: number | undefined, nowMs: number): string {
  if (expiresAtMs === undefined) return '';
  const minutes = Math.max(0, Math.round((expiresAtMs - nowMs) / 60000));
  return minutes <= 0 ? ' · expiring now' : ` · expires in ${minutes}m`;
}

export function deviceWaitPaneLines(d: DeviceWaitStateV1, nowMs: number, width = DETAIL_W): string[] {
  if (d.family === 'orcarouter') return d.phase === 'waiting'
    ? ['On the sign-in page, enter this code:', `    ${d.userCode ?? ''}`, ...wrapHard(d.verificationUri ?? '', width), d.copied ? 'copied to clipboard' : d.copyNote ?? 'c copies the URL · esc cancels']
    : ['Connect OrcaRouter', 'esc cancels'];
  if (d.phase === 'starting') {
    return [`Connect ${deviceFamilyWords(d.family, d.regionWords)}`, '', 'Opening sign-in…', '', 'esc cancels — nothing is stored'];
  }
  if (d.phase === 'finishing') {
    return [
      `Connect ${deviceFamilyWords(d.family, d.regionWords)}`,
      '',
      'Finishing sign-in…',
    ];
  }
  const lines: string[] = ['On the sign-in page, enter this code:'];
  lines.push(`    ${d.userCode ?? ''}`);
  lines.push('If nothing opened, visit:');
  lines.push(...wrapHard(d.verificationUri ?? '', width));
  lines.push(`waiting${expiryWords(d.expiresAtMs, nowMs)}`);
  if (d.note !== undefined) {
    const wrapped = wrapPlain(d.note, width);
    lines.push(...(wrapped.length > 2 ? [...wrapped.slice(0, 1), wrapped[1]!.slice(0, width - 1) + '…'] : wrapped));
  }
  lines.push(d.copied ? 'copied to clipboard' : d.copyNote ?? 'c copies the URL · esc cancels');
  return lines;
}


export type HandlesLegId = 'openai-browser' | 'openrouter-browser' | 'openrouter-headless' | 'gemini-oauth' | 'gemini-plan' | 'gemini-ai-plan' | 'devin-browser' | 'devin-headless';

export interface HandlesWaitStateV1 {
  leg: HandlesLegId;
  phase: 'waiting' | 'exchanging';
  authorizeUrl?: string;
  listenerNote?: string;
  copied: boolean;
  copyNote?: string | null;
}

export function handlesWaitPaneLines(h: HandlesWaitStateV1, draftLen: number, width = DETAIL_W): string[] {
  if (h.phase === 'exchanging') {
    const words = 'Finishing sign-in…';
    return [...wrapPlain(words, width), '', 'esc cancels'];
  }
  const headless = h.leg === 'openrouter-headless' || h.leg === 'devin-headless';
  const opening =
    h.leg === 'openrouter-headless'
      ? 'Open this URL on any signed-in browser; OpenRouter displays a code — paste it below.'
      : h.leg === 'devin-headless'
        ? DEVIN_HEADLESS_WORDS
      : h.leg === 'gemini-oauth'
        ? `${geminiGuideStep(6).title}: ${geminiGuideStep(6).detail}`
        : h.leg === 'gemini-plan'
          ? `${GEMINI_PLAN_LEG_TITLE}: ${GEMINI_PLAN_LEG_DETAIL}`
          : h.leg === 'gemini-ai-plan'
            ? `${GEMINI_AI_PLAN_LEG_TITLE}: ${GEMINI_AI_PLAN_LEG_DETAIL}`
            : 'Finish signing in in the browser.';
  const lines: string[] = [...wrapPlain(opening, width)];
  if (h.listenerNote !== undefined) {
    const wrapped = wrapPlain(h.listenerNote, width);
    lines.push(...(wrapped.length > 2 ? [...wrapped.slice(0, 1), wrapped[1]!.slice(0, width - 1) + '…'] : wrapped));
  }
  lines.push(headless ? 'URL:' : 'If nothing opened, visit:');
  lines.push(...wrapHard(h.authorizeUrl ?? '', width));
  lines.push(maskedDraftLine(draftLen).replace('code:', headless ? 'code:' : 'paste:'));
  lines.push(handlesWaitWayOut(h, draftLen));
  return lines;
}

export function handlesWaitWayOut(h: HandlesWaitStateV1, draftLen: number): string {
  if (h.copied) return 'copied to clipboard';
  if (typeof h.copyNote === 'string') return h.copyNote;
  const copy = draftLen === 0 && h.authorizeUrl !== undefined;
  const device = draftLen === 0 && h.leg === 'openai-browser';
  if (copy && device) return 'c copy · d device · esc cancel';
  if (copy) return 'c copy url · esc cancel';
  if (device) return 'd device · esc cancel';
  return 'esc cancel';
}

export interface OpenaiDeviceStateV1 {
  userCode?: string;
  verifyHint?: string;
  copied: boolean;
  copyNote?: string | null;
}

export function openaiDevicePaneLines(d: OpenaiDeviceStateV1, width = DETAIL_W): string[] {
  if (d.userCode === undefined) {
    return ['Opening sign-in…', '', 'esc cancels — nothing is stored'];
  }
  const lines: string[] = ['On any signed-in browser, enter this', 'one-time code:'];
  lines.push(`    ${d.userCode}`);
  if (d.verifyHint !== undefined) lines.push(...wrapPlain(d.verifyHint, width));
  lines.push('Waiting for approval…');
  lines.push(d.copied ? 'copied to clipboard' : d.copyNote ?? 'c copies the code · esc stops watching');
  return lines;
}

export interface GeminiClientStateV1 {
  step: 1 | 2 | 3 | 4 | 5;
  from: 'walk' | 'pick';
  field: 'id' | 'secret';
  clientId: string;
  note: string | null;
  opened?: GeminiGuideOpenState;
}

export function geminiClientPaneLines(c: GeminiClientStateV1, draftLen: number, draft: string): string[] {
  const pane = geminiGuidePaneLines({
    step: c.step,
    ...(c.opened ? { opened: c.opened } : {}),
    ...(c.note !== null && c.step !== 5 ? { note: c.note } : {}),
    compact: true,
  });
  const address = (text: string): string[] => {
    const at = text.indexOf('https://');
    return at > 0 ? [text.slice(0, at).trimEnd(), ...wrapHard(text.slice(at), DETAIL_W)] : wrapHard(text, DETAIL_W);
  };
  const wrapped = (tones: string[]): string[] =>
    pane.filter(line => tones.includes(line.tone)).flatMap(line => (line.tone === 'address' ? address(line.text) : wrapPlain(line.text, DETAIL_W)));
  const lines: string[] = wrapped(['title', 'current']);
  if (c.step !== 5) {
    lines.push(...wrapped(['address', 'status', 'note']));
    lines.push('↵ next · o open · esc back');
    lines.push(...wrapped(['detail']));
    return lines;
  }
  if (c.field === 'id') {
    lines.push(`id: ${clampText(draft, DETAIL_W - 5)}▌`);
  } else {
    lines.push(...wrapPlain(`id: ${c.clientId} ✓`, DETAIL_W));
    lines.push(`secret (optional, ↵ skips): ${maskedDraftLine(draftLen).replace('code: ', '')}`);
  }
  if (c.note !== null) lines.push(...wrapPlain(c.note, DETAIL_W));
  lines.push(c.field === 'id' ? '↵ continues · esc back' : '↵ stores · esc back to the id');
  lines.push(...wrapped(['detail']));
  if (c.field === 'secret') lines.push(...wrapPlain(GEMINI_CLIENT_STORED_UNVERIFIED_NOTE, DETAIL_W));
  return lines;
}

interface SignInCardStateV1 {
  view: SignInCardView;
  sel: number;
  copied: boolean;
  copyNote?: string | null;
}

const closed = (words: string, mark: string): string => (/[.:?!…]$/.test(words) ? words : `${words}${mark}`);

function signInCardTyped({ view }: SignInCardStateV1, draft: string): string {
  return `${view.asking?.secret === true ? '•'.repeat(Math.min(draft.length, 24)) : draft}▌`;
}

function signInCardCopyWords({ copied, copyNote }: SignInCardStateV1): string[] {
  return copied ? ['copied to clipboard'] : typeof copyNote === 'string' ? [copyNote] : [];
}

function signInCardPaneLines(state: SignInCardStateV1, draft: string, width: number): string[] {
  const { view, sel } = state;
  const asking = view.asking;
  return [
    ...signInCardLines(view).flatMap(line => (line === view.page?.url ? wrapHard(line, width) : wrapPlain(line, width))),
    ...(asking === undefined ? [] : asking.choices !== undefined
      ? [...wrapPlain(asking.label, width), ...asking.choices.map((choice, index) => pickRow(choice.label, index, sel))]
      : [...wrapPlain(closed(asking.label, ':'), width), ...wrapHard(signInCardTyped(state, draft), width), ...(asking.hint === undefined ? [] : wrapPlain(asking.hint, width))]),
    ...signInCardCopyWords(state).flatMap(words => wrapPlain(words, width)),
  ];
}

function signInCardNotice(state: SignInCardStateV1, draft: string): string {
  const { view, sel } = state;
  const asking = view.asking;
  return [
    ...signInCardLines(view).map(line => (line === view.note ? closed(line, '.') : line.trim())),
    ...(asking === undefined ? [] : asking.choices !== undefined
      ? [asking.label, asking.choices.map((choice, index) => (index === sel ? `❯ ${choice.label}` : choice.label)).join(' · ')]
      : [closed(asking.label, ':'), signInCardTyped(state, draft), ...(asking.hint === undefined ? [] : [`(${asking.hint})`])]),
    ...signInCardCopyWords(state),
  ].join(' ');
}

export type LoginsFlowPaneV1 =
  | { kind: 'anthropic'; snap: AnthropicLoginSnapshot; draftLen: number; backToPicker?: boolean }
  | { kind: 'pick'; pick: LoginsPickId; pickSel: number; planGated?: true }
  | { kind: 'key'; leg: FaceKeyLegId; note: string | null; draftLen: number; storing: boolean; opened?: GeminiGuideOpenState; page?: KeyPageAsk }
  | { kind: 'device'; device: DeviceWaitStateV1; nowMs: number }
  | { kind: 'handles'; handles: HandlesWaitStateV1; draftLen: number }
  | { kind: 'opdevice'; opdevice: OpenaiDeviceStateV1 }
  | { kind: 'client'; client: GeminiClientStateV1; draftLen: number; draft: string }
  | { kind: 'add'; add: AddEndpointState; draft: string; confirmSel: number }
  | { kind: 'host'; host: HostCardState; draft: string; sel: number }
  | { kind: 'endpoint'; name: string; step: 'action' | 'remove'; sel: number }
  | { kind: 'signin'; signin: SignInCardStateV1; draft: string }
  | { kind: 'receipt'; receipt: string; ok: boolean; whole?: true; backToPicker?: boolean };

const pickRow = (label: string, index: number, sel: number): string => `${index === sel ? '❯' : ' '} ${label}`;

function hostCardPaneLines(host: HostCardState, draft: string, sel: number): string[] {
  const prompt = hostCardPrompt(host);
  const typed = host.step === 'key' ? '•'.repeat(Math.min(draft.length, 24)) : draft;
  const found = keyHostById(host.id);
  return [
    ...hostCardLines(host).flatMap(line => wrapPlain(line, DETAIL_W)),
    ...(hostCardPicksAddress(host) && found !== undefined ? hostAddressRows(found).map((row, index) => pickRow(row.label, index, sel)) : []),
    ...(host.step === 'confirm' ? UNNAMED_CONFIRM_ROWS.map((row, index) => pickRow(row.label, index, sel)) : []),
    ...(prompt !== null ? wrapHard(`${prompt}${typed}▌`, DETAIL_W) : []),
    ...(host.note !== null ? ['', ...wrapPlain(host.note, DETAIL_W)] : []),
  ];
}

function endpointPaneLines(name: string, step: 'action' | 'remove', sel: number): string[] {
  return step === 'remove'
    ? [...wrapPlain(endpointRemoveLine(name), DETAIL_W), ...ENDPOINT_REMOVE_ROWS.map((row, index) => pickRow(row.label, index, sel))]
    : [`Endpoint ${name}`, ...ENDPOINT_ACTION_ROWS.map((row, index) => pickRow(row.label, index, sel))];
}

function addEndpointPaneLines(add: AddEndpointState, draft: string, confirmSel: number): string[] {
  const prompt = addEndpointPrompt(add.step);
  const typed = add.step === 'key' ? '•'.repeat(Math.min(draft.length, 24)) : draft;
  return [
    ...wrapPlain(addEndpointHeading(add), DETAIL_W),
    ...addEndpointInfoLines(add, draft).flatMap(line => wrapPlain(line, DETAIL_W)),
    ...(prompt !== null ? wrapHard(`${prompt}${typed}▌`, DETAIL_W) : []),
    ...(add.step === 'confirm' ? UNNAMED_CONFIRM_ROWS.map((row, index) => pickRow(row.label, index, confirmSel)) : []),
    ...(add.note !== null ? ['', ...wrapPlain(add.note, DETAIL_W)] : []),
  ];
}

export function loginsFlowLegendOf(pane: LoginsFlowPaneV1): string {
  switch (pane.kind) {
    case 'anthropic':
      return anthropicFlowLegendOf(pane.snap, pane.draftLen);
    case 'pick':
      return '↑↓ move · ↵ pick · esc back';
    case 'key':
      return pane.storing ? 'checking…' : pane.leg === 'xai-management' || pane.leg === 'mistral-admin' ? '↵ store key · empty/esc skip' : '↵ store key · esc back';
    case 'device':
      return pane.device.phase === 'waiting' ? 'c copy url · esc cancel' : 'esc cancel';
    case 'handles': {
      if (pane.handles.phase !== 'waiting') return 'esc cancel';
      const copy = pane.draftLen === 0 && pane.handles.authorizeUrl !== undefined;
      const device = pane.draftLen === 0 && pane.handles.leg === 'openai-browser';
      return `↵ submit paste${copy ? ' · c copy' : ''}${device ? ' · d device' : ''} · esc cancel`;
    }
    case 'opdevice':
      return 'c copy code · esc stop watching';
    case 'client':
      return pane.client.step !== 5 ? '↵ next · o open · esc back' : pane.client.field === 'id' ? '↵ continue · esc back' : '↵ store · esc back';
    case 'add':
      return pane.add.step === 'reading' || pane.add.step === 'writing' ? 'checking…' : pane.add.step === 'confirm' ? '↑↓ move · ↵ pick · esc back' : '↵ next · esc back';
    case 'host':
      return pane.host.step === 'storing' ? 'checking…' : pane.host.step === 'confirm' || hostCardPicksAddress(pane.host) ? '↑↓ move · ↵ pick · esc back' : pane.host.step === 'key' ? '↵ store key · esc back' : '↵ next · esc back';
    case 'endpoint':
      return '↑↓ move · ↵ pick · esc back';
    case 'signin':
      return signInCardLegend(pane.signin.view, pane.draft.length);
    case 'receipt':
      return '↵ done';
  }
}

export function loginsFlowStatusOf(pane: LoginsFlowPaneV1): string {
  switch (pane.kind) {
    case 'anthropic':
      return anthropicFlowStatusOf(pane.snap, pane.backToPicker === true);
    case 'pick':
      switch (pane.pick) {
        case 'xai':
          return 'xAI — Grok subscription or API key';
        case 'nous':
          return 'Nous Portal — account sign-in or API key';
        case 'orcarouter':
          return 'OrcaRouter — device-code sign-in or API key';
        case 'meta':
          return META_LOGIN_FAMILY_LABEL;
        case 'anthropic':
          return 'Anthropic — subscription or usage-based billing';
        case 'openai':
          return 'OpenAI — subscription or key';
        case 'zai':
          return 'which Z.AI key is this?';
        case 'moonshot':
          return 'Kimi — sign in or paste a key';
        case 'huggingface':
          return 'Hugging Face — sign in or paste a token';
        case 'kimi-region':
          return 'which deployment holds your account?';
        case 'openrouter':
          return 'OpenRouter — three doors';
        case 'gemini':
          return 'Gemini — an API key or a Google account';
        case 'devin':
          return 'Devin — browser sign-in or API key';
      }
      break;
    case 'key':
      return pane.storing ? 'checking the key' : `paste ${keyLegTitle(pane.leg)}`;
    case 'device':
      return pane.device.family === 'orcarouter' ? 'OrcaRouter sign-in' : pane.device.phase === 'finishing'
        ? 'Finishing sign-in…'
        : `waiting on the ${pane.device.family === 'moonshot' ? 'Kimi' : pane.device.family === 'xai' ? 'Grok' : pane.device.family === 'nous' ? 'Nous Portal' : pane.device.family === 'meta' ? 'Meta' : 'Hub'} device code`;
    case 'handles':
      return pane.handles.phase === 'exchanging'
        ? 'Finishing sign-in…'
        : pane.handles.leg === 'gemini-oauth' || pane.handles.leg === 'gemini-plan' || pane.handles.leg === 'gemini-ai-plan'
          ? 'waiting on the Google sign-in'
          : pane.handles.leg === 'openai-browser'
            ? 'waiting on the OpenAI sign-in'
            : pane.handles.leg === 'devin-browser' || pane.handles.leg === 'devin-headless'
              ? 'waiting on the Devin sign-in'
              : 'waiting on the OpenRouter sign-in';
    case 'opdevice':
      return 'waiting on the OpenAI device code';
    case 'client':
      return `Google account — step ${pane.client.step} of 6`;
    case 'add':
      return ADD_ENDPOINT_TITLE;
    case 'host': {
      const host = keyHostById(pane.host.id);
      return host === undefined ? pane.host.id : hostRowLabel(host);
    }
    case 'endpoint':
      return `endpoint ${pane.name}`;
    case 'signin':
      return pane.signin.view.title;
    case 'receipt':
      return pane.ok ? `connected — ${signedInStatusWayOut(pane.backToPicker === true)}` : 'not connected — ↵ returns to the roster';
  }
}

export function loginsFlowCopyUnconfirmed(pane: LoginsFlowPaneV1): boolean {
  switch (pane.kind) {
    case 'anthropic':
      return pane.snap.flow.name === 'waiting' && typeof pane.snap.copyNote === 'string';
    case 'device':
      return pane.device.phase === 'waiting' && typeof pane.device.copyNote === 'string';
    case 'handles':
      return pane.handles.phase === 'waiting' && typeof pane.handles.copyNote === 'string';
    case 'opdevice':
      return typeof pane.opdevice.copyNote === 'string';
    case 'signin':
      return pane.signin.view.page !== undefined && typeof pane.signin.copyNote === 'string';
    default:
      return false;
  }
}

export function loginsFlowAddressOf(pane: LoginsFlowPaneV1): string | null {
  switch (pane.kind) {
    case 'anthropic':
      return pane.snap.flow.name === 'waiting' ? pane.snap.flow.url : null;
    case 'device':
      return pane.device.phase === 'waiting' ? pane.device.verificationUri ?? null : null;
    case 'handles':
      return pane.handles.phase === 'waiting' ? pane.handles.authorizeUrl ?? null : null;
    case 'signin':
      return pane.signin.view.page?.url ?? null;
    default:
      return null;
  }
}

export function loginsAddressRows(rows: readonly string[], address: string): ReadonlySet<number> {
  const held = new Set<number>();
  let at = 0;
  for (let i = 0; i < rows.length && at < address.length; i++) {
    const tokens = rows[i]!.split(/[\s│]+/).filter(Boolean);
    if (at === 0 && tokens.some(token => token.length > 1 && token.startsWith('…') && address.endsWith(token.slice(1)))) {
      held.add(i);
      break;
    }
    const start = at;
    const next = tokens
      .filter(token => address.startsWith(token, start) && (start > 0 || token.length >= Math.min(12, address.length)))
      .sort((a, b) => b.length - a.length)[0];
    if (next === undefined) {
      if (at > 0) break;
      continue;
    }
    held.add(i);
    at += next.length;
  }
  return held;
}

export function loginsFlowNoticeOf(pane: LoginsFlowPaneV1): string | null {
  if (pane.kind === 'signin') return signInCardNotice(pane.signin, pane.draft);
  if (pane.kind === 'receipt' && pane.whole === true) return pane.receipt;
  return pane.kind === 'pick' || pane.kind === 'client' ? null : loginsFlowPaneLines(pane, Number.MAX_SAFE_INTEGER).filter(Boolean).join(' ');
}

export function loginsFlowPaneLines(pane: LoginsFlowPaneV1, width = DETAIL_W): string[] {
  switch (pane.kind) {
    case 'anthropic':
      return anthropicFlowPaneLines(pane.snap, pane.draftLen, pane.backToPicker === true, width);
    case 'pick':
      return loginsPickPaneLines(pane.pick, pane.pickSel);
    case 'key':
      return keyPromptPaneLines(pane.leg, pane.note, pane.draftLen, pane.storing, pane.opened, pane.page);
    case 'device':
      return deviceWaitPaneLines(pane.device, pane.nowMs, width);
    case 'handles':
      return handlesWaitPaneLines(pane.handles, pane.draftLen, width);
    case 'opdevice':
      return openaiDevicePaneLines(pane.opdevice, width);
    case 'client':
      return geminiClientPaneLines(pane.client, pane.draftLen, pane.draft);
    case 'add':
      return addEndpointPaneLines(pane.add, pane.draft, pane.confirmSel);
    case 'host':
      return hostCardPaneLines(pane.host, pane.draft, pane.sel);
    case 'endpoint':
      return endpointPaneLines(pane.name, pane.step, pane.sel);
    case 'signin':
      return signInCardPaneLines(pane.signin, pane.draft, width);
    case 'receipt':
      return receiptPaneLines(pane.receipt, pane.ok, pane.backToPicker === true, pane.whole === true);
  }
}

export type OpenFlowState =
  | { kind: 'anthropic' }
  | { kind: 'pick'; pick: LoginsPickId; planGate?: GeminiPlanGate }
  | { kind: 'key'; leg: FaceKeyLegId; note: string | null; storing: boolean; opened?: GeminiGuideOpenState; page?: KeyPageAsk }
  | { kind: 'device'; device: DeviceWaitStateV1 }
  | { kind: 'handles'; handles: HandlesWaitStateV1 }
  | { kind: 'opdevice'; opdevice: OpenaiDeviceStateV1 }
  | { kind: 'client'; client: GeminiClientStateV1 }
  | { kind: 'add'; add: AddEndpointState; confirmSel: number }
  | { kind: 'host'; host: HostCardState; sel: number }
  | { kind: 'endpoint'; name: string; step: 'action' | 'remove'; sel: number }
  | { kind: 'signin'; signin: SignInCardStateV1; card: SignInCard }
  | { kind: 'receipt'; receipt: string; ok: boolean; whole?: true };
