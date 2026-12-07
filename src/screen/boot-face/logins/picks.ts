import { activateMetaSource, liveMetaConnectFacts, metaConnectRowAction } from '../../../models/roads/meta/metaLogin.js';
import { moonshotStoredRegion } from '../../../models/roads/moonshot/moonshotAccounts.js';
import { activateGeminiSource } from '../../../models/roads/gemini/geminiLogin.js';
import { disconnectGeminiAiPlanAtGoogle } from '../../../models/roads/gemini/geminiAccounts.js';
import { AGY_ROW_VALUE, refreshAgyRowFacts, runAgyRow } from '../../../models/sign-in/agy-connect/agyConnectRow.js';
import { GEMINI_API_KEY_PAGE, geminiGuideOpeningStep, liveGeminiConnectFacts, geminiConnectRowAction, pressGeminiPlanGate } from '../../../models/sign-in/gemini-connect/geminiConnectGuide.js';
import { openBrowser } from '../../../platform/host-os/browser.js';
import type { LoginsArmV1 } from './facts.js';
import { ADD_ENDPOINT_ROW_VALUE } from '../../../models/sign-in/flow-cards/loginFamilyRows.js';
import { ADD_ENDPOINT_START, compatCardHostOf, hostAddressRows, hostCardStart } from '../../../models/sign-in/flow-cards/compatCardWords.js';
import type { LoginsPickId } from './pickLines.js';
import type { LoginsFlowContext } from './context.js';
import { offeredSignIn } from '../../../models/sign-in/slot/rows.js';
import { startSignInCardOf } from './runs.js';
import { showHostCard } from './flowKeys.js';
import { showKeyLeg } from './keyLegs.js';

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
      showKeyLeg(ctx, 'mistral');
      return;
    case 'nous':
      openPick('nous');
      return;
    case 'orcarouter':
      openPick('orcarouter');
      return;
    case 'zen':
      showKeyLeg(ctx, 'zen');
      return;
    case 'minimax':
    case 'together':
    case 'cohere':
    case 'groq':
    case 'melious':
      showKeyLeg(ctx, arm.row.value);
      return;
    case 'cerebras':
      showKeyLeg(ctx, 'cerebras');
      return;
    case 'fireworks':
      showKeyLeg(ctx, 'fireworks');
      return;
    case 'qwen':
      showKeyLeg(ctx, 'qwen');
      return;
    case 'bedrock':
      showKeyLeg(ctx, 'bedrock');
      return;
    case 'deepseek':
      showKeyLeg(ctx, 'deepseek');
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
      void refreshAgyRowFacts();
      openPick('gemini');
      return;
  }
}

export function resolvePickOf(ctx: LoginsFlowContext, pick: LoginsPickId, value: string): void {
  const { flowRef, setFlow, setDraft, startDeviceRun, openGuideStep, startHandlesRun, model, openPick } = ctx;
  setDraft('');
  const kept = offeredSignIn(value);
  if (kept !== undefined) {
    startSignInCardOf(ctx, kept);
    return;
  }
  switch (pick) {
    case 'anthropic':
      if (value === 'key') {
        showKeyLeg(ctx, 'anthropic-key');
        return;
      }
      setFlow({ kind: 'anthropic' });
      model.reset();
      model.start(value === 'claudeai');
      return;
    case 'xai':
      if (value === 'key') showKeyLeg(ctx, 'xai');
      else startDeviceRun('xai');
      return;
    case 'nous':
      if (value === 'key') showKeyLeg(ctx, 'nous');
      else startDeviceRun('nous');
      return;
    case 'orcarouter':
      if (value === 'key') showKeyLeg(ctx, 'orcarouter');
      else startDeviceRun('orcarouter');
      return;
    case 'devin':
      if (value === 'key') showKeyLeg(ctx, 'devin-key');
      else startHandlesRun(value === 'browser' ? 'devin-browser' : 'devin-headless');
      return;
    case 'meta':
      if ((value === 'key' || value === 'device') && metaConnectRowAction(liveMetaConnectFacts(), value) === 'activate') {
        setFlow({ kind: 'receipt', ...activateMetaSource(value === 'key' ? 'api-key' : 'muse-code') });
        return;
      }
      if (value === 'key') showKeyLeg(ctx, 'meta');
      else startDeviceRun('meta');
      return;
    case 'openai':
      if (value === 'key') {
        showKeyLeg(ctx, 'openai-key');
        return;
      }
      startHandlesRun('openai-browser');
      return;
    case 'zai':
      showKeyLeg(ctx, value === 'coding' ? 'zai-coding' : 'zai-general');
      return;
    case 'moonshot':
      if (value === 'key') {
        showKeyLeg(ctx, 'moonshot-key');
        return;
      }
      openPick('kimi-region', moonshotStoredRegion() === 'mainland-cn' ? 1 : 0);
      return;
    case 'huggingface':
      if (value === 'token') {
        showKeyLeg(ctx, 'hf-token');
        return;
      }
      startDeviceRun('huggingface');
      return;
    case 'kimi-region':
      startDeviceRun('moonshot', value === 'mainland-cn' ? 'mainland-cn' : 'global');
      return;
    case 'openrouter':
      if (value === 'key') {
        showKeyLeg(ctx, 'openrouter-key');
        return;
      }
      startHandlesRun(value === 'browser' ? 'openrouter-browser' : 'openrouter-headless');
      return;
    case 'gemini':
      if (value === AGY_ROW_VALUE) {
        void runAgyRow().then(run => setFlow({ kind: 'receipt', receipt: run.lines.join(' '), ok: run.ok, whole: true }));
        return;
      }
      if ((value === 'key' || value === 'google' || value === 'plan' || value === 'ai-plan') && geminiConnectRowAction(liveGeminiConnectFacts(), value) === 'activate') {
        setFlow({ kind: 'receipt', ...activateGeminiSource(value === 'key' ? 'api-key' : value === 'google' ? 'oauth' : value) });
        return;
      }
      if (value === 'ai-plan') {
        startHandlesRun('gemini-ai-plan');
        return;
      }
      if (value === 'ai-plan-off') {
        void disconnectGeminiAiPlanAtGoogle().then(outcome => setFlow({ kind: 'receipt', ...outcome }));
        return;
      }
      if (value === 'plan') {
        const held = flowRef.current?.kind === 'pick' ? flowRef.current.planGate : undefined;
        const gate = pressGeminiPlanGate(held, lapsed => setFlow(f => (f?.kind === 'pick' && f.planGate?.firstAtMs === lapsed.firstAtMs ? { kind: 'pick', pick: f.pick } : f)));
        if (gate === 'go') startHandlesRun('gemini-plan');
        else setFlow({ kind: 'pick', pick: 'gemini', planGate: gate });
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
