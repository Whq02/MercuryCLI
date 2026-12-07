import { OPENAI_DEVICE_STOPPED_RECEIPT } from '../../../models/roads/openai/openaiLogin.js';
import { writeGeminiOauthClientConfig } from '../../../models/roads/gemini/geminiAccounts.js';
import { copyForSignIn, signInCopySaid, SIGN_IN_COPY_ACK_MS } from '../../../models/sign-in/signInCopy.js';
import type { OpenFlowState } from './flowLines.js';
import { showSignInAddressLine } from './lentTerminal.js';
import type { LoginsFlowContext } from './context.js';
import { openBrowser } from '../../../platform/host-os/browser.js';
import type { Key } from '../../themedRenderer.js';
import { isClickSlop, type TextGesture } from '../../renderer/events/text-gesture.js';
import { startTimeout } from '../../../platform/async/timers.js';
import { ENDPOINT_ACTION_ROWS, ENDPOINT_REMOVE_ROWS, UNNAMED_CONFIRM_ROWS, addEndpointBack, addEndpointConfirm, addEndpointRun, addEndpointSubmit, hostAddressRows, hostCardBack, hostCardChoose, hostCardConfirm, hostCardKeyPage, hostCardPicksAddress, hostCardRun, hostCardSubmit, removeEndpoint, type AddEndpointMove, type HostCardMove, type HostCardState } from '../../../models/sign-in/flow-cards/compatCardWords.js';
import { keyHostById } from '../../../models/hosts/keyHost.js';
import { keyPasteGuardNote } from '../../widgets/faces/keyPasteGuards.js';

export function receiptFlowKeys(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'receipt' }>, key: Key): void {
  const { refreshFacts, closeFlow, settleSignedIn } = ctx;
  if (key.return || key.escape) {
    if (current.ok) settleSignedIn();
    else {
      refreshFacts();
      closeFlow();
    }
  }
}

export function deviceFlowKeys(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'device' }>, input: string, key: Key): void {
  const { deviceRunRef, setDraft, openPick } = ctx;
  if (key.escape) {
    deviceRunRef.current += 1;
    setDraft('');
    openPick(current.device.family);
    return;
  }
  if (input === 'c' && !key.ctrl && !key.meta) copyDeviceAddress(ctx, current);
}

function copyDeviceAddress(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'device' }>): void {
  const { deviceRunRef, setFlow } = ctx;
  if (current.device.phase !== 'waiting' || current.device.verificationUri === undefined) return;
  if (typeof current.device.copyNote === 'string') {
    void showSignInAddressLine(current.device.verificationUri);
    return;
  }
  const run = deviceRunRef.current;
  void copyForSignIn(current.device.verificationUri).then(answer => {
    if (run !== deviceRunRef.current) return;
    setFlow(f => (f?.kind === 'device' ? { kind: 'device', device: { ...f.device, ...signInCopySaid(answer, 'URL') } } : f));
    if (answer !== 'copied') return;
    startTimeout(() => {
      if (run !== deviceRunRef.current) return;
      setFlow(f => (f?.kind === 'device' ? { kind: 'device', device: { ...f.device, copied: false } } : f));
    }, SIGN_IN_COPY_ACK_MS);
  });
}

function copyHandlesAddress(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'handles' }>): void {
  const { deviceRunRef, setFlow } = ctx;
  const h = current.handles;
  if (h.phase !== 'waiting' || h.authorizeUrl === undefined) return;
  if (typeof h.copyNote === 'string') {
    void showSignInAddressLine(h.authorizeUrl);
    return;
  }
  const run = deviceRunRef.current;
  void copyForSignIn(h.authorizeUrl).then(answer => {
    if (run !== deviceRunRef.current) return;
    setFlow(f => (f?.kind === 'handles' ? { kind: 'handles', handles: { ...f.handles, ...signInCopySaid(answer, 'URL') } } : f));
    if (answer !== 'copied') return;
    startTimeout(() => {
      if (run !== deviceRunRef.current) return;
      setFlow(f => (f?.kind === 'handles' ? { kind: 'handles', handles: { ...f.handles, copied: false } } : f));
    }, SIGN_IN_COPY_ACK_MS);
  });
}

function copyAnthropicAddress({ model }: LoginsFlowContext): void {
  const snap = model.flow;
  if (snap.name !== 'waiting') return;
  if (typeof model.copyNote === 'string') void showSignInAddressLine(snap.url);
  else model.copyUrl();
}

function copyFlowAddress(ctx: LoginsFlowContext): void {
  const current = ctx.flowRef.current;
  if (current === null) return;
  if (current.kind === 'device') copyDeviceAddress(ctx, current);
  else if (current.kind === 'handles') copyHandlesAddress(ctx, current);
  else if (current.kind === 'signin') copySignInCardAddress(ctx, current);
  else if (current.kind === 'anthropic') copyAnthropicAddress(ctx);
}

export type AddressPress = { col: number; row: number };

export function addressDragGesture(ctx: LoginsFlowContext, held: { current: AddressPress | null }, gesture: TextGesture): boolean {
  if (gesture.kind === 'press') {
    held.current = { col: gesture.localCol, row: gesture.localRow };
    return true;
  }
  const press = held.current;
  if (gesture.kind !== 'release' || press === null) return true;
  held.current = null;
  if (!isClickSlop(press, { col: gesture.localCol, row: gesture.localRow })) copyFlowAddress(ctx);
  return true;
}

export function handlesFlowKeys(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'handles' }>, input: string, key: Key): void {
  const { draftRef, deviceRunRef, handlesRef, setFlow, setDraft, closeFlow, startOpenaiDeviceRun, openPick } = ctx;
  const h = current.handles;
  if (key.escape) {
    deviceRunRef.current += 1;
    handlesRef.current?.cancel('cancelled from the logins layer');
    handlesRef.current = null;
    setDraft('');
    if (h.leg === 'openai-browser') closeFlow();
    else if (h.leg === 'gemini-oauth' || h.leg === 'gemini-plan' || h.leg === 'gemini-ai-plan') openPick('gemini');
    else if (h.leg === 'devin-browser' || h.leg === 'devin-headless') openPick('devin');
    else openPick('openrouter');
    return;
  }
  if (key.return) {
    const value = draftRef.current.trim();
    if (value === '' || h.phase !== 'waiting') return;
    setDraft('');
    setFlow(f => (f?.kind === 'handles' ? { kind: 'handles', handles: { ...f.handles, phase: 'exchanging' } } : f));
    handlesRef.current?.completeWithRedirect(value);
    return;
  }
  if (input === 'c' && !key.ctrl && !key.meta && h.phase === 'waiting' && draftRef.current === '' && h.authorizeUrl !== undefined) {
    copyHandlesAddress(ctx, current);
    return;
  }
  if (input === 'd' && !key.ctrl && !key.meta && h.leg === 'openai-browser' && h.phase === 'waiting' && draftRef.current === '') {
    handlesRef.current?.cancel('switching to the device-code flow');
    handlesRef.current = null;
    setDraft('');
    startOpenaiDeviceRun();
    return;
  }
  if (h.phase !== 'waiting') return;
  if (key.backspace || key.delete) {
    setDraft(d => d.slice(0, -1));
    return;
  }
  if (key.ctrl || key.meta || key.tab || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
  if (input.length > 0 && !/[\x00-\x1f\x7f]/.test(input)) setDraft(d => d + input);
}

export function opdeviceFlowKeys(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'opdevice' }>, input: string, key: Key): void {
  const { deviceRunRef, setFlow, setDraft } = ctx;
  if (key.escape) {
    deviceRunRef.current += 1;
    setDraft('');
    setFlow({ kind: 'receipt', receipt: OPENAI_DEVICE_STOPPED_RECEIPT, ok: false });
    return;
  }
  if (input === 'c' && !key.ctrl && !key.meta && current.opdevice.userCode !== undefined) {
    const run = deviceRunRef.current;
    void copyForSignIn(current.opdevice.userCode).then(answer => {
      if (run !== deviceRunRef.current) return;
      setFlow(f => (f?.kind === 'opdevice' ? { kind: 'opdevice', opdevice: { ...f.opdevice, ...signInCopySaid(answer, 'code') } } : f));
      if (answer !== 'copied') return;
      startTimeout(() => {
        if (run !== deviceRunRef.current) return;
        setFlow(f => (f?.kind === 'opdevice' ? { kind: 'opdevice', opdevice: { ...f.opdevice, copied: false } } : f));
      }, SIGN_IN_COPY_ACK_MS);
    });
  }
}

export function clientFlowKeys(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'client' }>, input: string, key: Key): void {
  const { draftRef, setFlow, setDraft, openGuideStep, startHandlesRun, openPick } = ctx;
  const c = current.client;
  if (c.step !== 5) {
    if (key.escape) {
      if (c.step === 1) {
        setDraft('');
        openPick('gemini');
        return;
      }
      openGuideStep((c.step - 1) as 1 | 2 | 3 | 4, c.from);
      return;
    }
    if (key.return) {
      openGuideStep((c.step + 1) as 2 | 3 | 4 | 5, c.from);
      return;
    }
    if (input === 'o' && !key.ctrl && !key.meta) openGuideStep(c.step, c.from, c.note);
    return;
  }
  if (key.escape) {
    if (c.field === 'secret') {
      setDraft(c.clientId);
      setFlow({ kind: 'client', client: { ...c, field: 'id', note: null } });
      return;
    }
    setDraft('');
    if (c.from === 'pick') openPick('gemini');
    else openGuideStep(4, 'walk');
    return;
  }
  if (key.return) {
    if (c.field === 'id') {
      const value = draftRef.current.trim();
      if (!value) {
        setFlow({ kind: 'client', client: { ...c, note: 'The client id is required (the secret is optional for Desktop clients).' } });
        return;
      }
      setDraft('');
      setFlow({ kind: 'client', client: { ...c, field: 'secret', clientId: value, note: null } });
      return;
    }
    try {
      writeGeminiOauthClientConfig({
        clientId: c.clientId,
        ...(draftRef.current.trim() ? { clientSecret: draftRef.current.trim() } : {}),
      });
    } catch (error) {
      setFlow({ kind: 'client', client: { ...c, note: `Could not store the client config: ${String((error as Error).message ?? error)}` } });
      return;
    }
    setDraft('');
    startHandlesRun('gemini-oauth');
    return;
  }
  if (key.backspace || key.delete) {
    setDraft(d => d.slice(0, -1));
    return;
  }
  if (key.ctrl || key.meta || key.tab || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
  if (input.length > 0 && !/[\x00-\x1f\x7f]/.test(input)) setDraft(d => d + input);
}

export function keyFlowKeys(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'key' }>, input: string, key: Key): void {
  const { draftRef, setDraft, submitKey, keyEscape } = ctx;
  if (key.escape) {
    if (!current.storing) keyEscape(current.leg);
    return;
  }
  if (key.return) {
    if (!current.storing) submitKey(current.leg, draftRef.current);
    return;
  }
  if (current.storing) return;
  if (key.backspace || key.delete) {
    setDraft(d => d.slice(0, -1));
    return;
  }
  if (key.ctrl || key.meta || key.tab || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
  if (input.length > 0 && !/[\x00-\x1f\x7f]/.test(input)) setDraft(d => d + input);
}

export function anthropicFlowKeys(ctx: LoginsFlowContext, input: string, key: Key): void {
  const { draftRef, setDraft, closeFlow, settleSignedIn, model } = ctx;
  const snap = model.flow;
  if (key.escape) {
    if (snap.name === 'success') {
      settleSignedIn();
      return;
    }
    model.reset();
    closeFlow();
    return;
  }
  if (key.return) {
    if (snap.name === 'success') {
      settleSignedIn();
      return;
    }
    if (snap.name === 'error') {
      setDraft('');
      model.retry();
      return;
    }
    if (snap.name === 'waiting' && model.pastePromptUp) {
      if (!model.submitCode(draftRef.current)) setDraft('');
      return;
    }
    return;
  }
  if (input === 'c' && !key.ctrl && !key.meta && snap.name === 'waiting' && model.pastePromptUp && draftRef.current === '') {
    copyAnthropicAddress(ctx);
    return;
  }
  if (key.backspace || key.delete) {
    setDraft(d => d.slice(0, -1));
    return;
  }
  if (key.ctrl || key.meta || key.tab || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
  if (snap.name === 'waiting' && model.pastePromptUp && input.length > 0 && !/[\x00-\x1f\x7f]/.test(input)) {
    setDraft(d => d + input);
  }
}

function addFlowKeys(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'add' }>, input: string, key: Key): void {
  const { draftRef, setDraft, setFlow, closeFlow, flowRef } = ctx;
  const { add } = current;
  const apply = (move: AddEndpointMove | null): void => {
    if (move === null) {
      closeFlow();
      return;
    }
    if (move.done !== undefined) {
      setDraft('');
      setFlow({ kind: 'receipt', receipt: move.done.receipt, ok: move.done.ok, whole: true });
      return;
    }
    setDraft(move.draft);
    setFlow({ kind: 'add', add: move.state, confirmSel: 0 });
    if (move.next !== undefined) void addEndpointRun(move.state, move.next).then(after => {
      if (flowRef.current?.kind === 'add') apply(after);
    });
  };
  const busy = add.step === 'reading' || add.step === 'writing';
  if (key.escape) {
    if (!busy) apply(addEndpointBack(add));
    return;
  }
  if (busy) return;
  if (add.step === 'confirm') {
    if (key.upArrow || key.downArrow || key.wheelUp || key.wheelDown) setFlow({ ...current, confirmSel: current.confirmSel === 0 ? 1 : 0 });
    else if (key.return) apply(addEndpointConfirm(add, UNNAMED_CONFIRM_ROWS[current.confirmSel]!.value));
    return;
  }
  if (key.return) {
    apply(addEndpointSubmit(add, draftRef.current));
    return;
  }
  typeInto(ctx, input, key);
}

function typeInto(ctx: LoginsFlowContext, input: string, key: Key): void {
  if (key.backspace || key.delete) {
    ctx.setDraft(d => d.slice(0, -1));
    return;
  }
  if (key.ctrl || key.meta || key.tab || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
  if (input.length > 0 && !/[\x00-\x1f\x7f]/.test(input)) ctx.setDraft(d => d + input);
}

export function showHostCard(ctx: LoginsFlowContext, host: HostCardState, sel: number): void {
  const page = hostCardKeyPage(host);
  ctx.setFlow({ kind: 'host', host: page === null ? host : { ...host, page: 'asked' }, sel });
  if (page === null) return;
  void openBrowser(page).then(opened => {
    if (opened) ctx.setFlow(f => (f?.kind === 'host' && f.host.id === host.id && f.host.page === 'asked' ? { ...f, host: { ...f.host, page: 'opened' } } : f));
  });
}

function hostFlowKeys(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'host' }>, input: string, key: Key): void {
  const { draftRef, setDraft, setFlow, closeFlow, flowRef } = ctx;
  const { host } = current;
  const found = keyHostById(host.id);
  const apply = (move: HostCardMove | null): void => {
    if (move === null) {
      closeFlow();
      return;
    }
    if (move.done !== undefined) {
      setDraft('');
      setFlow({ kind: 'receipt', receipt: move.done.receipt, ok: move.done.ok, whole: true });
      return;
    }
    setDraft(move.draft);
    showHostCard(ctx, move.state, 0);
    if (move.next !== undefined) void hostCardRun(move.state).then(after => {
      if (flowRef.current?.kind === 'host') apply(after);
    });
  };
  if (host.step === 'storing' || found === undefined) return;
  if (key.escape) {
    apply(hostCardBack(host));
    return;
  }
  const rows = hostCardPicksAddress(host) ? hostAddressRows(found) : host.step === 'confirm' ? [...UNNAMED_CONFIRM_ROWS] : null;
  if (rows !== null) {
    const up = key.upArrow || key.wheelUp;
    if (up || key.downArrow || key.wheelDown) setFlow({ ...current, sel: (current.sel + (up ? rows.length - 1 : 1)) % rows.length });
    else if (key.return) apply(host.step === 'confirm' ? hostCardConfirm(host, rows[current.sel]!.value) : hostCardChoose(host, rows[current.sel]!.value));
    return;
  }
  if (key.return) {
    const raw = draftRef.current;
    const guard = host.step === 'key' && raw.trim() ? keyPasteGuardNote(raw.trim(), { stores: `the key for ${found.label}` }) : null;
    if (guard !== null) setFlow({ ...current, host: { ...host, note: guard } });
    else apply(hostCardSubmit(host, raw));
    return;
  }
  typeInto(ctx, input, key);
}

function endpointFlowKeys(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'endpoint' }>, key: Key): void {
  const { setFlow, closeFlow, setDraft } = ctx;
  const rows = current.step === 'remove' ? ENDPOINT_REMOVE_ROWS : ENDPOINT_ACTION_ROWS;
  if (key.escape) {
    if (current.step === 'remove') setFlow({ ...current, step: 'action', sel: 0 });
    else closeFlow();
    return;
  }
  if (key.upArrow || key.downArrow || key.wheelUp || key.wheelDown) {
    setFlow({ ...current, sel: current.sel === 0 ? 1 : 0 });
    return;
  }
  if (!key.return) return;
  const choice = rows[current.sel]!.value;
  if (current.step === 'action') {
    if (choice === 'remove') setFlow({ ...current, step: 'remove', sel: 0 });
    else {
      setDraft('');
      setFlow({ kind: 'key', leg: `compat/${current.name}`, note: null, storing: false });
    }
    return;
  }
  if (choice === 'remove') void removeEndpoint(current.name).then(outcome => setFlow({ kind: 'receipt', receipt: outcome.receipt, ok: outcome.ok, whole: true }));
  else setFlow({ ...current, step: 'action', sel: 0 });
}

function copySignInCardAddress(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'signin' }>): void {
  const { deviceRunRef, setFlow } = ctx;
  const address = current.signin.view.page?.url;
  if (address === undefined) return;
  if (typeof current.signin.copyNote === 'string') {
    void showSignInAddressLine(address);
    return;
  }
  const run = deviceRunRef.current;
  void copyForSignIn(address).then(answer => {
    if (run !== deviceRunRef.current) return;
    setFlow(f => (f?.kind === 'signin' ? { ...f, signin: { ...f.signin, ...signInCopySaid(answer, 'URL') } } : f));
    if (answer !== 'copied') return;
    startTimeout(() => {
      if (run !== deviceRunRef.current) return;
      setFlow(f => (f?.kind === 'signin' ? { ...f, signin: { ...f.signin, copied: false } } : f));
    }, SIGN_IN_COPY_ACK_MS);
  });
}

function signInCardFlowKeys(ctx: LoginsFlowContext, current: Extract<OpenFlowState, { kind: 'signin' }>, input: string, key: Key): void {
  const { draftRef, setDraft, setFlow, closeFlow } = ctx;
  const { view, sel } = current.signin;
  if (key.escape) {
    closeFlow();
    return;
  }
  const choices = view.asking?.choices;
  if (choices !== undefined) {
    const up = key.upArrow || key.wheelUp;
    if (up || key.downArrow || key.wheelDown) setFlow({ ...current, signin: { ...current.signin, sel: (sel + (up ? choices.length - 1 : 1)) % choices.length } });
    else if (key.return) current.card.answer(choices[sel]!.value);
    return;
  }
  if (input === 'c' && !key.ctrl && !key.meta && draftRef.current === '' && view.page?.waits === true) {
    copySignInCardAddress(ctx, current);
    return;
  }
  if (view.asking === undefined) return;
  if (key.return) {
    if (current.card.answer(draftRef.current)) setDraft('');
    return;
  }
  typeInto(ctx, input, key);
}

export function compatFlowKeys(ctx: LoginsFlowContext, current: OpenFlowState, input: string, key: Key): boolean {
  if (current.kind === 'add') addFlowKeys(ctx, current, input, key);
  else if (current.kind === 'host') hostFlowKeys(ctx, current, input, key);
  else if (current.kind === 'endpoint') endpointFlowKeys(ctx, current, key);
  else if (current.kind === 'signin') signInCardFlowKeys(ctx, current, input, key);
  else return false;
  return true;
}
