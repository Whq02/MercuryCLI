import { activateMetaSource, liveMetaConnectFacts, metaConnectRowAction } from '../../../models/roads/meta/metaLogin.js';
import { moonshotStoredRegion } from '../../../models/roads/moonshot/moonshotAccounts.js';
import { activateGeminiSource } from '../../../models/roads/gemini/geminiLogin.js';
import { GEMINI_API_KEY_PAGE, geminiGuideOpeningStep, liveGeminiConnectFacts, geminiConnectRowAction } from '../../../models/sign-in/gemini-connect/geminiConnectGuide.js';
import { openBrowser } from '../../../platform/host-os/browser.js';
import type { LoginsArmV1 } from './facts.js';
import { ADD_ENDPOINT_ROW_VALUE } from '../../../models/sign-in/flow-cards/loginFamilyRows.js';
import { ADD_ENDPOINT_START, compatCardHostOf, hostAddressRows, hostCardStart } from '../../../models/sign-in/flow-cards/compatCardWords.js';
import type { LoginsPickId } from './pickLines.js';
import type { LoginsFlowContext } from './context.js';
import { offeredSignIn } from '../../../models/sign-in/slot/rows.js';
import { startSignInCardOf } from './runs.js';
import { showHostCard } from './flowKeys.js';

export function openFlowOf(ctx: LoginsFlowContext, arm: LoginsArmV1): void {
  const { xaiApiReceipt, mistralApiReceipt, setFlow, setNotice, setDraft, openPick } = ctx;
  setDraft('');
  setNotice(null);
  if (arm.row.value === ADD_ENDPOINT_ROW_VALUE) {
    setFlow({ kind: 'add', add: ADD_ENDPOINT_START, confirmSel: 0 });
    return;
  }
  const signIn = offeredSignIn(arm.row.value);
  if (signIn !== undefined) {
    startSignInCardOf(ctx, signIn);
    return;
  }
  if (arm.row.value.startsWith('compat/')) {
    const name = arm.row.value.slice('compat/'.length);
    const host = compatCardHostOf(name);
    if (host === undefined) {
      setFlow({ kind: 'endpoint', name, step: 'action', sel: 0 });
      return;
    }
    const start = hostCardStart(host);
    setDraft(start.draft);
    showHostCard(ctx, start.state, Math.max(0, hostAddressRows(host).findIndex(row => row.value === start.state.address)));
    return;
  }
  switch (arm.row.value) {
    case 'anthropic':
      openPick('anthropic');
      return;
    case 'zai':
      openPick('zai');
      return;
    case 'meta':
      openPick('meta');
      return;
    case 'mistral':
      mistralApiReceipt.current = 'Mistral API key kept.';
      setFlow({ kind: 'key', leg: 'mistral', note: null, storing: false });
      return;
    case 'nous':
      openPick('nous');
      return;
    case 'orcarouter':
      openPick('orcarouter');
      return;
    case 'zen':
      setFlow({ kind: 'key', leg: 'zen', note: null, storing: false });
      return;
    case 'minimax':
    case 'together':
    case 'cohere':
    case 'groq':
    case 'melious':
      setFlow({ kind: 'key', leg: arm.row.value, note: null, storing: false });
      return;
    case 'cerebras':
      setFlow({ kind: 'key', leg: 'cerebras', note: null, storing: false });
      return;
    case 'fireworks':
      setFlow({ kind: 'key', leg: 'fireworks', note: null, storing: false });
      return;
    case 'qwen':
      setFlow({ kind: 'key', leg: 'qwen', note: null, storing: false });
      return;
    case 'bedrock':
      setFlow({ kind: 'key', leg: 'bedrock', note: null, storing: false });
      return;
    case 'deepseek':
      setFlow({ kind: 'key', leg: 'deepseek', note: null, storing: false });
      return;
    case 'xai':
      xaiApiReceipt.current = 'xAI API key kept.';
      openPick('xai');
      return;
    case 'moonshot':
      openPick('moonshot');
      return;
    case 'huggingface':
      openPick('huggingface');
      return;
    case 'openai':
      openPick('openai');
      return;
    case 'openrouter':
      openPick('openrouter');
      return;
    case 'devin':
      openPick('devin');
      return;
    case 'gemini':
      openPick('gemini');
      return;
  }
}

export function resolvePickOf(ctx: LoginsFlowContext, pick: LoginsPickId, value: string): void {
  const { setFlow, setDraft, startDeviceRun, openGuideStep, startHandlesRun, model, openPick } = ctx;
  setDraft('');
  const kept = offeredSignIn(value);
  if (kept !== undefined) {
    startSignInCardOf(ctx, kept);
    return;
  }
  switch (pick) {
    case 'anthropic':
      if (value === 'key') {
        setFlow({ kind: 'key', leg: 'anthropic-key', note: null, storing: false });
        return;
      }
      setFlow({ kind: 'anthropic' });
      model.reset();
      model.start(value === 'claudeai');
      return;
    case 'xai':
      if (value === 'key') setFlow({ kind: 'key', leg: 'xai', note: null, storing: false });
      else startDeviceRun('xai');
      return;
    case 'nous':
      if (value === 'key') setFlow({ kind: 'key', leg: 'nous', note: null, storing: false });
      else startDeviceRun('nous');
      return;
    case 'orcarouter':
      if (value === 'key') setFlow({ kind: 'key', leg: 'orcarouter', note: null, storing: false });
      else startDeviceRun('orcarouter');
      return;
    case 'devin':
      if (value === 'key') setFlow({ kind: 'key', leg: 'devin-key', note: null, storing: false });
      else startHandlesRun(value === 'browser' ? 'devin-browser' : 'devin-headless');
      return;
    case 'meta':
      if ((value === 'key' || value === 'device') && metaConnectRowAction(liveMetaConnectFacts(), value) === 'activate') {
        setFlow({ kind: 'receipt', ...activateMetaSource(value === 'key' ? 'api-key' : 'muse-code') });
        return;
      }
      if (value === 'key') setFlow({ kind: 'key', leg: 'meta', note: null, storing: false });
      else startDeviceRun('meta');
      return;
    case 'openai':
      if (value === 'key') {
        setFlow({ kind: 'key', leg: 'openai-key', note: null, storing: false });
        return;
      }
      startHandlesRun('openai-browser');
      return;
    case 'zai':
      setFlow({ kind: 'key', leg: value === 'coding' ? 'zai-coding' : 'zai-general', note: null, storing: false });
      return;
    case 'moonshot':
      if (value === 'key') {
        setFlow({ kind: 'key', leg: 'moonshot-key', note: null, storing: false });
        return;
      }
      openPick('kimi-region', moonshotStoredRegion() === 'mainland-cn' ? 1 : 0);
      return;
    case 'huggingface':
      if (value === 'token') {
        setFlow({ kind: 'key', leg: 'hf-token', note: null, storing: false });
        return;
      }
      startDeviceRun('huggingface');
      return;
    case 'kimi-region':
      startDeviceRun('moonshot', value === 'mainland-cn' ? 'mainland-cn' : 'global');
      return;
    case 'openrouter':
      if (value === 'key') {
        setFlow({ kind: 'key', leg: 'openrouter-key', note: null, storing: false });
        return;
      }
      startHandlesRun(value === 'browser' ? 'openrouter-browser' : 'openrouter-headless');
      return;
    case 'gemini':
      if ((value === 'key' || value === 'google' || value === 'plan') && geminiConnectRowAction(liveGeminiConnectFacts(), value) === 'activate') {
        setFlow({ kind: 'receipt', ...activateGeminiSource(value === 'key' ? 'api-key' : value === 'plan' ? 'plan' : 'oauth') });
        return;
      }
      if (value === 'plan') {
        startHandlesRun('gemini-plan');
        return;
      }
      if (value === 'key') {
        setFlow({ kind: 'key', leg: 'gemini-key', note: null, storing: false, opened: 'opening' });
        void openBrowser(GEMINI_API_KEY_PAGE.address).then(ok => {
          setFlow(f => (f?.kind === 'key' && f.leg === 'gemini-key' ? { ...f, opened: ok ? 'opened' : 'failed' } : f));
        });
        return;
      }
      if (value === 'client') {
        openGuideStep(5, 'pick');
        return;
      }
      if (geminiGuideOpeningStep(liveGeminiConnectFacts()) === 6) {
        startHandlesRun('gemini-oauth');
        return;
      }
      openGuideStep(1, 'walk');
      return;
  }
}
