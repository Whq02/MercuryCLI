import figures from 'figures';
import type { BootMenuData } from '../../../../assets/splash/splash-core.mjs';
import { loginsSwitchableFamily, loginsEntryOf, loginsLegendOf, loginsSummaryRows, loginsStatusLine, type LoginsScreenFactsV1, loginsSortedArms, loginsDetailLines } from './facts.js';
import { loginsPickOptions } from './pickLines.js';
import { GEMINI_PLAN_GATE_LINE } from '../../../models/sign-in/gemini-connect/geminiConnectGuide.js';
import { loginRowMatches } from '../../../models/sign-in/flow-cards/loginFamilyRows.js';
import { loginsSearchCount, loginsSearchPlaceholder, type LoginsSearch } from '../../../models/sign-in/flow-cards/loginsSearch.js';
import type { useAnthropicLoginModel } from '../../widgets/faces/anthropicLoginModel.js';
import { type LoginsFlowPaneV1, loginsFlowPaneLines, type OpenFlowState, loginsFlowStatusOf, loginsFlowLegendOf, loginsFlowNoticeOf, loginsFlowCopyUnconfirmed } from './flowLines.js';

export function loginsMenuModelOf(
  facts: LoginsScreenFactsV1,
  opts: {
    selIdx: number;
    environment: { model: string; critter: string; critterHue: string; dirBase: string; dirTail: string };
    statusNote?: string | null;
    glowWord?: BootMenuData['glowWord'];
    notice?: string | null;
    flow?: LoginsFlowPaneV1;
    search?: Pick<LoginsSearch, 'filter' | 'filterFocus'>;
    width?: number;
  },
): BootMenuData {
  const sorted = loginsSortedArms(facts);
  const search = opts.search ?? { filter: '', filterFocus: false };
  const arms = sorted.filter(arm => loginRowMatches(arm.row, search.filter));
  const count = loginsSearchCount(search, arms.length, sorted.length);
  const selected = opts.selIdx >= 0 ? arms[opts.selIdx] : undefined;
  const pick = opts.flow?.kind === 'pick' ? opts.flow : null;
  const signIn = opts.flow !== undefined ? loginsFlowNoticeOf(opts.flow) : null;
  const flowPane =
    opts.flow !== undefined
      ? {
          detailOverride: loginsFlowPaneLines(opts.flow),
          ...((opts.flow.kind === 'key' && (opts.flow.leg === 'xai' || opts.flow.leg === 'xai-management' || opts.flow.leg === 'mistral' || opts.flow.leg === 'mistral-admin')) || signIn !== null ? { detailOverrideConfirms: true } : {}),
          ...(signIn !== null ? { detailOverrideWhole: signIn } : {}),
          ...(loginsFlowCopyUnconfirmed(opts.flow) ? { detailOverrideOverList: true } : {}),
          legend: loginsFlowLegendOf(opts.flow),
          statusRight: loginsFlowStatusOf(opts.flow),
        }
      : null;
  return {
    title: count === null ? 'logins' : `logins · ${count}`,
    ...(pick === null && opts.flow === undefined ? { search: { text: search.filter, placeholder: loginsSearchPlaceholder(search.filterFocus), focused: search.filterFocus } } : {}),
    fitLabels: true,
    pointer: figures.pointer,
    steadyLeft: true,
    summaryRows: loginsSummaryRows(facts, opts.notice ?? null),
    noticeLine: opts.notice ?? null,
    environment: opts.environment,
    entries:
      pick !== null
        ? loginsPickOptions(pick.pick).map(option => ({
            label: option.label,
            group: 'pick',
            groupTitle:
              pick.pick === 'anthropic'
                ? 'Anthropic'
                : pick.pick === 'openai'
                ? 'OpenAI'
                : pick.pick === 'zai'
                  ? 'which key is this?'
                  : pick.pick === 'moonshot'
                    ? 'Kimi (Moonshot)'
                    : pick.pick === 'huggingface'
                      ? 'Hugging Face'
                      : pick.pick === 'openrouter'
                        ? 'OpenRouter'
                        : pick.pick === 'gemini'
                          ? 'Google Gemini'
                          : pick.pick === 'xai' ? 'xAI (Grok)' : pick.pick === 'nous' ? 'Nous Portal' : pick.pick === 'orcarouter' ? 'OrcaRouter' : pick.pick === 'meta' ? 'Meta (Muse)' : pick.pick === 'devin' ? 'Devin' : 'which deployment?',
            summary: '',
            valueLabel: '',
            valueIsDefault: true,
            pinnedVal: null,
            detail: null,
            ...(pick.planGated === true && option.value === 'plan' ? { warn: GEMINI_PLAN_GATE_LINE } : {}),
          }))
        : arms.map(a => loginsEntryOf(a, facts)),
    selIdx: pick !== null ? pick.pickSel : opts.selIdx,
    statusRight: opts.statusNote ?? loginsStatusLine(facts),
    legend: loginsLegendOf(selected !== undefined && loginsSwitchableFamily(selected, facts) !== null, search, opts.width),
    moreHint: '… (the trail continues — taller terminal)',
    ...(selected !== undefined ? { detailOverride: loginsDetailLines(selected, facts) } : {}),
    ...(opts.glowWord !== undefined ? { glowWord: opts.glowWord } : {}),
    ...(flowPane ?? {}),
  };
}

export function loginsFlowPaneOf(flow: OpenFlowState, model: ReturnType<typeof useAnthropicLoginModel>, draft: string, pickList: { selectedIndex: number }, onSignedIn: (() => void) | undefined): LoginsFlowPaneV1 {
  return (
    flow.kind === 'anthropic'
      ? {
          kind: 'anthropic' as const,
          snap: {
            flow: model.flow,
            pastePromptUp: model.pastePromptUp,
            noCodeYet: model.noCodeYet,
            browserOpened: model.browserOpened,
            copied: model.copied,
            copyNote: model.copyNote ?? null,
            shadowWarning: model.shadowWarning,
            accountLabel: model.accountLabel,
          },
          draftLen: draft.length,
          ...(onSignedIn !== undefined ? { backToPicker: true } : {}),
        }
      : flow.kind === 'pick'
        ? { kind: 'pick' as const, pick: flow.pick, pickSel: pickList.selectedIndex, ...(flow.planGate !== undefined ? { planGated: true as const } : {}) }
        : flow.kind === 'key'
          ? { kind: 'key' as const, leg: flow.leg, note: flow.note, draftLen: draft.length, storing: flow.storing, ...(flow.opened ? { opened: flow.opened } : {}), ...(flow.page ? { page: flow.page } : {}) }
          : flow.kind === 'device'
            ? { kind: 'device' as const, device: flow.device, nowMs: Date.now() }
            : flow.kind === 'handles'
              ? { kind: 'handles' as const, handles: flow.handles, draftLen: draft.length }
              : flow.kind === 'opdevice'
                ? { kind: 'opdevice' as const, opdevice: flow.opdevice }
                : flow.kind === 'client'
                  ? { kind: 'client' as const, client: flow.client, draftLen: draft.length, draft }
                  : flow.kind === 'add'
                    ? { kind: 'add' as const, add: flow.add, draft, confirmSel: flow.confirmSel }
                    : flow.kind === 'host'
                      ? { kind: 'host' as const, host: flow.host, draft, sel: flow.sel }
                      : flow.kind === 'endpoint'
                        ? { kind: 'endpoint' as const, name: flow.name, step: flow.step, sel: flow.sel }
                        : flow.kind === 'signin'
                          ? { kind: 'signin' as const, signin: flow.signin, draft }
                          : { kind: 'receipt' as const, receipt: flow.receipt, ok: flow.ok, ...(flow.whole === true ? { whole: true as const } : {}), ...(onSignedIn !== undefined ? { backToPicker: true } : {}) }
  );
}
