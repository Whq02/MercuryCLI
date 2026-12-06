
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M from '../../src/engine/messages/messages.ts';
import { CORPUS, COMPOSITE, TOOLS_FIXTURE } from './fixtures.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const GOLDEN_PATH = join(HERE, 'goldens.json');
const RECORD_ONLY = process.argv.filter(arg => arg.startsWith('--record-only=')).map(arg => arg.slice('--record-only='.length));
const RECORD = process.argv.includes('--record') || RECORD_ONLY.length > 0;

const UUID_SUB_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ISO_SUB_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z/g;

function makeNormalizer() {
  const uuids = new Map<string, string>();
  const times = new Map<string, string>();
  const normScalar = (v: unknown): unknown => {
    if (typeof v === 'function') return `«fn/${(v as { length: number }).length}»`;
    if (typeof v === 'symbol') return `«symbol:${String(v)}»`;
    if (typeof v === 'bigint') return `«bigint:${v}»`;
    if (typeof v !== 'string') return v;
    return v
      .replace(UUID_SUB_RE, m => {
        const k = m.toLowerCase();
        if (!uuids.has(k)) uuids.set(k, `«u${uuids.size + 1}»`);
        return uuids.get(k)!;
      })
      .replace(ISO_SUB_RE, m => {
        if (!m.startsWith('2026-01-01T00:')) return '«ts»';
        if (!times.has(m)) times.set(m, `«t${times.size + 1}»`);
        return times.get(m)!;
      });
  };
  const norm = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return normScalar(v);
    if (Array.isArray(v)) return v.map(norm);
    if (v instanceof Map) {
      return {
        '«map»': [...v.entries()]
          .map(([k, val]) => [norm(k), norm(val)])
          .sort((a, b) => JSON.stringify(a[0]).localeCompare(JSON.stringify(b[0]))),
      };
    }
    if (v instanceof Set) {
      return { '«set»': [...v].map(norm).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) };
    }
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const val = (v as Record<string, unknown>)[k];
      if (val === undefined || typeof val === 'function') continue;
      out[k] = norm(val);
    }
    return out;
  };
  return norm;
}

const snap = (fn: () => unknown): unknown => {
  const norm = makeNormalizer();
  try {
    const v = norm(fn());
    return v === undefined ? '«undefined»' : v;
  } catch (e) {
    return { '«throws»': e instanceof Error ? e.message.slice(0, 200) : String(e) };
  }
};

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const cases: Record<string, () => unknown> = {};
const covered = new Set<string>();
const add = (exportName: string, caseName: string, fn: () => unknown) => {
  covered.add(exportName);
  cases[`${exportName}/${caseName}`] = fn;
};

for (const c of [
  'INTERRUPT_MESSAGE',
  'INTERRUPT_MESSAGE_FOR_TOOL_USE',
  'CANCEL_MESSAGE',
  'REJECT_MESSAGE',
  'REJECT_MESSAGE_WITH_REASON_PREFIX',
  'CREWMATE_REJECT_MESSAGE',
  'CREWMATE_REJECT_MESSAGE_WITH_REASON_PREFIX',
  'DENIAL_WORKAROUND_GUIDANCE',
  'AUTO_REJECT_MESSAGE',
  'DONT_ASK_REJECT_MESSAGE',
  'NO_RESPONSE_REQUESTED',
  'SYNTHETIC_TOOL_RESULT_PLACEHOLDER',
  'SYNTHETIC_MODEL',
  'SYNTHETIC_MESSAGES',
  'EMPTY_LOOKUPS',
  'EMPTY_STRING_SET',
] as const) {
  add(c, 'value', () => (M as Record<string, unknown>)[c]);
}

const allFixtures: Array<[string, () => unknown[]]> = [
  ...Object.entries(CORPUS).map(
    ([name, msgs]) => [name, () => clone(msgs)] as [string, () => unknown[]],
  ),
  ['composite', () => clone(COMPOSITE)],
];
const perFixture = (exportName: string, run: (msgs: never[]) => unknown) => {
  for (const [fixName, get] of allFixtures) {
    add(exportName, fixName, () => run(get() as never[]));
  }
};

perFixture('normalizeMessages', m => M.normalizeMessages(m));
perFixture('normalizeMessagesForAPI', m => M.normalizeMessagesForAPI(m, TOOLS_FIXTURE as never));
perFixture('reorderMessagesInUI', m =>
  M.reorderMessagesInUI(M.normalizeMessages(m) as never, [] as never),
);
perFixture('reorderAttachmentsForAPI', m => M.reorderAttachmentsForAPI(m));
perFixture('filterUnresolvedToolUses', m => M.filterUnresolvedToolUses(m));
perFixture('filterWhitespaceOnlyAssistantMessages', m => M.filterWhitespaceOnlyAssistantMessages(m));
perFixture('filterOrphanedThinkingOnlyMessages', m => M.filterOrphanedThinkingOnlyMessages(m));
perFixture('stripSignatureBlocks', m => M.stripSignatureBlocks(m));
perFixture('stripUnsignedThinkingBlocks', m => M.stripUnsignedThinkingBlocks(m as never));
perFixture('ensureToolResultPairing', m =>
  M.ensureToolResultPairing(
    (m as { type: string }[]).filter(x => x.type === 'user' || x.type === 'assistant') as never,
  ),
);
perFixture('healWalkableForWire', m => M.healWalkableForWire(m as never));
perFixture('orderToolResultsByUse', m => M.orderToolResultsByUse(M.healWalkableForWire(m as never)));
add('isUnsignedThinkingBlock', 'unsigned-empty-sig', () =>
  M.isUnsignedThinkingBlock({ type: 'thinking', thinking: 't', signature: '' } as never),
);
add('isUnsignedThinkingBlock', 'unsigned-missing-sig', () =>
  M.isUnsignedThinkingBlock({ type: 'thinking', thinking: 't' } as never),
);
add('isUnsignedThinkingBlock', 'signed', () =>
  M.isUnsignedThinkingBlock({ type: 'thinking', thinking: 't', signature: 'sig-1' } as never),
);
add('isUnsignedThinkingBlock', 'non-thinking', () =>
  M.isUnsignedThinkingBlock({ type: 'text', text: 't' } as never),
);
perFixture('buildMessageLookups', m => M.buildMessageLookups(M.normalizeMessages(m) as never, m));
perFixture('buildNestedLookups', m =>
  M.buildNestedLookups(
    (M.normalizeMessages(m) as { type: string }[])
      .filter(x => x.type === 'user' || x.type === 'assistant')
      .map(message => ({ message })) as never,
  ),
);
perFixture('getLastAssistantMessage', m => M.getLastAssistantMessage(m));
perFixture('hasToolCallsInLastAssistantTurn', m => M.hasToolCallsInLastAssistantTurn(m));
perFixture('getToolResultIDs', m => M.getToolResultIDs(m));
perFixture('getToolUseIDs', m => M.getToolUseIDs(M.normalizeMessages(m) as never));
perFixture('countToolCalls', m => ({ Read: M.countToolCalls(m, 'Read'), Bash: M.countToolCalls(m, 'Bash') }));
perFixture('hasSuccessfulToolCall', m => ({ Read: M.hasSuccessfulToolCall(m, 'Read'), Bash: M.hasSuccessfulToolCall(m, 'Bash') }));
perFixture('findLastFoldBoundaryIndex', m => M.findLastFoldBoundaryIndex(m));
perFixture('getMessagesAfterFoldBoundary', m => M.getMessagesAfterFoldBoundary(m));
perFixture('hasUnresolvedHooks', m =>
  M.hasUnresolvedHooks(M.normalizeMessages(m) as never, 'toolu_0004' as never, 'tool.after' as never),
);
perFixture('wrapMessagesInSystemReminder', m =>
  M.wrapMessagesInSystemReminder(
    (m as { type: string }[]).filter(x => x.type === 'user') as never,
  ),
);

add('mergeUserMessages', 'pair', () => {
  const [a, b] = [clone(CORPUS.basic![0]), clone(CORPUS.synthetic![2])];
  return M.mergeUserMessages(a as never, b as never);
});
add('mergeAssistantMessages', 'pair', () => {
  const [a, b] = [clone(CORPUS.thinking![1]), clone(CORPUS.thinking![2])];
  return M.mergeAssistantMessages(a as never, b as never);
});
add('mergeUserMessagesAndToolResults', 'pair', () => {
  const text = clone(CORPUS.toolTurn![0]);
  const toolRes = clone(CORPUS.toolTurn![2]);
  return M.mergeUserMessagesAndToolResults(text as never, toolRes as never);
});

const compositeMsgs = () => clone(COMPOSITE) as never[];
const perMessage = (exportName: string, run: (msg: never, i: number) => unknown) => {
  add(exportName, 'composite-map', () => compositeMsgs().map((m, i) => run(m, i)));
};
perMessage('isToolUseRequestMessage', m => M.isToolUseRequestMessage(m));
perMessage('isToolUseResultMessage', m => M.isToolUseResultMessage(m));
perMessage('isNotEmptyMessage', m => M.isNotEmptyMessage(m));
perMessage('isSyntheticMessage', m => M.isSyntheticMessage(m));
perMessage('isFoldBoundaryMessage', m => M.isFoldBoundaryMessage(m));
perMessage('isThinkingMessage', m => M.isThinkingMessage(m));
perMessage('isSystemLocalCommandMessage', m => M.isSystemLocalCommandMessage(m));
perMessage('shouldShowUserMessage', m => M.shouldShowUserMessage(m));
perMessage('getToolUseID', m => M.getToolUseID(m));
perMessage('deriveUUID', (_m, i) =>
  M.deriveUUID('00000000-0000-4000-8000-000000000099' as never, i),
);
perMessage('deriveShortMessageId', (_m, i) => M.deriveShortMessageId(`${(0x1a2b3c00 + i * 0x1111).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`));
perMessage('getAssistantMessageText', m => snapSafe(() => M.getAssistantMessageText(m)));
perMessage('getUserMessageText', m => snapSafe(() => M.getUserMessageText(m)));
add('stripToolReferenceBlocksFromUserMessage', 'toolTurn-user', () =>
  M.stripToolReferenceBlocksFromUserMessage(clone(CORPUS.toolTurn![2]) as never),
);
add('stripToolReferenceBlocksFromUserMessage', 'plain-user', () =>
  M.stripToolReferenceBlocksFromUserMessage(clone(CORPUS.basic![0]) as never),
);
add('stripCallerFieldFromAssistantMessage', 'toolTurn-assistant', () =>
  M.stripCallerFieldFromAssistantMessage(clone(CORPUS.toolTurn![1]) as never),
);
function snapSafe(fn: () => unknown): unknown {
  try {
    return fn();
  } catch (e) {
    return { '«throws»': e instanceof Error ? e.message.slice(0, 120) : String(e) };
  }
}

add('extractTag', 'basic', () => M.extractTag('<a>x</a><b>y</b>', 'b'));
add('extractTag', 'missing', () => M.extractTag('<a>x</a>', 'zzz'));
add('stripPromptXMLTags', 'basic', () =>
  M.stripPromptXMLTags('<system-reminder>inner</system-reminder> visible'),
);
add('stripPromptXMLTagsKeepEdges', 'basic', () =>
  M.stripPromptXMLTagsKeepEdges('lead <commit_analysis>\nnotes\n</commit_analysis>\ntail'),
);
add('stripPromptXMLTagsKeepEdges', 'edges', () =>
  M.stripPromptXMLTagsKeepEdges('  <context>x</context>  kept <pr_analysis>y</pr_analysis>\n  '),
);
add('stripPromptXMLTagsKeepEdges', 'untouched', () =>
  M.stripPromptXMLTagsKeepEdges('<system-reminder>inner</system-reminder> visible'),
);
add('wrapInSystemReminder', 'basic', () => M.wrapInSystemReminder('remember this'));
add('wrapCommandText', 'basic', () => M.wrapCommandText('/foo args'));
add('formatCommandInputTags', 'basic', () =>
  M.formatCommandInputTags('/compact', 'focus the summary'),
);
add('isEmptyMessageText', 'empty', () => M.isEmptyMessageText(''));
add('isEmptyMessageText', 'placeholder', () =>
  M.isEmptyMessageText('(no content)'),
);
add('isEmptyMessageText', 'real', () => M.isEmptyMessageText('actual text'));
add('extractTextContent', 'blocks', () =>
  M.extractTextContent([{ type: 'text', text: 'block text' }, { type: 'image' }] as never),
);
add('extractTextContent', 'separator', () =>
  M.extractTextContent(
    [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] as never,
    ' | ',
  ),
);
add('getContentText', 'blocks', () =>
  M.getContentText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] as never),
);
add('normalizeContentFromAPI', 'blocks', () =>
  M.normalizeContentFromAPI([{ type: 'text', text: 'x' }] as never, TOOLS_FIXTURE as never),
);
add('normalizeContentFromAPI', 'tool-use', () =>
  M.normalizeContentFromAPI(
    [{ type: 'tool_use', id: 'toolu_0031', name: 'Read', input: {} }] as never,
    TOOLS_FIXTURE as never,
  ),
);
add('mergeUserContentBlocks', 'basic', () =>
  M.mergeUserContentBlocks(
    [{ type: 'text', text: 'a' }] as never,
    [{ type: 'text', text: 'b' }] as never,
  ),
);
add('textForResubmit', 'composite', () => compositeMsgs().map(m => snapSafe(() => M.textForResubmit(m as never))));
add('prepareUserContent', 'no-blocks', () =>
  M.prepareUserContent({ inputString: 'hi', precedingInputBlocks: [] }),
);
add('prepareUserContent', 'with-blocks', () =>
  M.prepareUserContent({
    inputString: 'hi',
    precedingInputBlocks: [{ type: 'text', text: 'pre' }] as never,
  }),
);
add('normalizeAttachmentForAPI', 'todo', () =>
  snapSafe(() => M.normalizeAttachmentForAPI({ type: 'todo', itemCount: 1, context: 'x' } as never)),
);
const normalizedWithLookups = (msgs: unknown[]) => {
  const raw = clone(msgs) as never[];
  const normalized = M.normalizeMessages(raw as never) as never[];
  return { normalized, lookups: M.buildMessageLookups(normalized as never, raw) };
};
add('getSiblingToolUseIDs', 'toolTurn', () => {
  const raw = clone(CORPUS.toolTurn!) as never[];
  const normalized = M.normalizeMessages(raw as never) as never[];
  return (normalized as never[]).map(nm => M.getSiblingToolUseIDs(nm, raw as never));
});
add('getSiblingToolUseIDsFromLookup', 'toolTurn', () => {
  const { normalized, lookups } = normalizedWithLookups(CORPUS.toolTurn!);
  return normalized.map(nm => M.getSiblingToolUseIDsFromLookup(nm, lookups as never));
});
add('getProgressMessagesFromLookup', 'attachments', () => {
  const { normalized, lookups } = normalizedWithLookups(CORPUS.attachments!);
  return normalized.map(nm => M.getProgressMessagesFromLookup(nm, lookups as never));
});
add('hasUnresolvedHooksFromLookup', 'attachments', () => {
  const { lookups } = normalizedWithLookups(CORPUS.attachments!);
  return M.hasUnresolvedHooksFromLookup('toolu_0004', 'tool.after' as never, lookups as never);
});

add('createAssistantMessage', 'text', () => M.createAssistantMessage({ content: 'hello' }));
add('createAssistantMessage', 'empty', () => M.createAssistantMessage({ content: '' }));
add('createAssistantAPIErrorMessage', 'basic', () =>
  M.createAssistantAPIErrorMessage({ content: 'boom' }),
);
add('createUserMessage', 'pinned', () =>
  M.createUserMessage({ content: 'hi', uuid: '00000000-0000-4000-8000-000000000042' as never, timestamp: '2026-01-01T00:00:00.000Z' }),
);
add('createUserInterruptionMessage', 'basic', () => M.createUserInterruptionMessage({}));
add('createUserInterruptionMessage', 'tool-use', () =>
  M.createUserInterruptionMessage({ toolUse: true }),
);
const CUTS = [
  { kind: 'operator' },
  { kind: 'idle-timeout' },
  { kind: 'idle-timeout', detail: 'sub-agent scout (a1): no progress for 15m' },
  { kind: 'parent-stop' },
  { kind: 'cut', detail: 'the retry budget is spent' },
  { kind: 'cut' },
] as const;
const CUT_ROWS = [
  M.INTERRUPT_MESSAGE,
  M.INTERRUPT_MESSAGE_FOR_TOOL_USE,
  '[Request cut off by a no-progress timeout (the provider went quiet)]',
  '[Request cut off during tool use by a no-progress timeout (the provider went quiet): sub-agent scout (a1): no progress for 15m]',
  '[Request cut off: the workflow that ran this crewmate stopped]',
  '[Request cut off during tool use: the retry budget is spent]',
  'plain words',
  '[Request interrupted by user] and more',
];
add('createUserInterruptionMessage', 'deadline', () =>
  M.createUserInterruptionMessage({ reason: { code: 'DEADLINE_EXCEEDED' } }),
);
add('turnCutOf', 'operator', () =>
  [undefined, null, 'interrupt', 'crew-stop', 'user-skip', 'user-retry', { name: 'AbortError', message: 'This operation was aborted' }].map(r => M.turnCutOf(r)),
);
add('turnCutOf', 'typed', () =>
  [
    { code: 'DEADLINE_EXCEEDED' },
    new Error('the retry budget is spent'),
    { name: 'DeadlineExceededError', message: 'sub-agent scout (a1): no progress for 15m' },
    { code: 'DEADLINE_EXCEEDED', message: 'unattended turn: no progress for 30m' },
    42,
  ].map(r => M.turnCutOf(r)),
);
add('turnCutWhy', 'family', () => CUTS.map(cut => M.turnCutWhy(cut as never)));
add('turnCutLine', 'family', () =>
  [false, true].flatMap(toolUse => CUTS.map(cut => M.turnCutLine(cut as never, toolUse))),
);
add('turnCutResultText', 'family', () => CUTS.map(cut => M.turnCutResultText(cut as never)));
add('turnCutResultText', 'named', () => CUTS.map(cut => M.turnCutResultText(cut as never, 'Bash')));
add('turnCutOfText', 'pair', () => CUT_ROWS.map(t => M.turnCutOfText(t)));
add('isTurnCutText', 'pair', () => CUT_ROWS.map(t => M.isTurnCutText(t)));
add('createSyntheticUserCaveatMessage', 'basic', () =>
  snapSafe(() => M.createSyntheticUserCaveatMessage('caveat body' as never)),
);
add('createCommandAnswerMessage', 'basic', () =>
  snapSafe(() => M.createCommandAnswerMessage('<local-command-stdout>usage: /foo <name></local-command-stdout>')),
);
add('createCommandAnswerMessage', 'markdown', () =>
  snapSafe(() => M.createCommandAnswerMessage('<local-command-stdout>## Context Usage</local-command-stdout>', true)),
);
add('createHookContextMessage', 'basic', () =>
  snapSafe(() => M.createHookContextMessage('the ledger was copied before the fold')),
);
add('createModelSwitchBreadcrumbs', 'basic', () =>
  snapSafe(() => M.createModelSwitchBreadcrumbs('opus' as never, 'sonnet' as never)),
);
add('createProgressMessage', 'basic', () =>
  snapSafe(() =>
    M.createProgressMessage({
      toolUseID: 'toolu_0009',
      parentToolUseID: 'toolu_0008',
      data: { type: 'bash_progress', output: 'x' } as never,
    }),
  ),
);
add('createToolResultStopMessage', 'basic', () =>
  snapSafe(() => M.createToolResultStopMessage('toolu_0009' as never)),
);
add('createSystemMessage', 'basic', () =>
  snapSafe(() => M.createSystemMessage('note', 'info')),
);
add('createStreamCutMessage', 'basic', () =>
  M.createStreamCutMessage({ count: 1, content: 'OpenAI ended the stream after partial content — terminated (read-failed); asked the model to continue from where it stopped (continuation 1 of 1)', road: 'OpenAI', sent: 'terminated', code: 'read-failed' }),
);
add('createStreamCutMessage', 'no-facts', () => M.createStreamCutMessage({ count: 1, content: 'The provider stream dropped after partial content — asked the model to continue from where it stopped (continuation 1 of 1)' }));
add('createBusyRecoveryMessage', 'basic', () =>
  M.createBusyRecoveryMessage({ provider: 'Gemini', retries: 2, elapsedMs: 7000, content: 'Gemini answered HTTP 503 (api-UNAVAILABLE): busy words — retried after 1 s and 2 s, and the third request was answered.', status: 503, code: 'api-UNAVAILABLE' }),
);
add('createBusyRecoveryMessage', 'no-facts', () => M.createBusyRecoveryMessage({ provider: 'Gemini', retries: 1, elapsedMs: 1200, content: 'Gemini answered (api-UNAVAILABLE) — retried after 1 s, and the second request was answered.' }));
add('createSeatReceiptMessage', 'basic', () =>
  M.createSeatReceiptMessage('⇄ reslot applied — worker → claude-fable-5 @max', 'info'),
);
add('createSeatReceiptMessage', 'timeout-warning', () =>
  M.createSeatReceiptMessage('▲ reslot pending — worker → claude-fable-5 not observed applied after 10m', 'warning'),
);
add('createScheduledTaskFireMessage', 'basic', () =>
  snapSafe(() => M.createScheduledTaskFireMessage('daily')),
);
add('createTurnDurationMessage', 'basic', () =>
  snapSafe(() => M.createTurnDurationMessage(1234 as never)),
);
add('createAwaySummaryMessage', 'basic', () =>
  snapSafe(() => M.createAwaySummaryMessage('away note' as never)),
);
add('createModelTransitionMessage', 'basic', () =>
  snapSafe(() =>
    M.createModelTransitionMessage({
      previous: 'claude-opus-5',
      requested: 'claude-sonnet-5',
      applied: 'claude-sonnet-5',
      resolution: 'applied',
      boundary: 'idle',
      crossProvider: false,
      cacheDisposition: 'keyed-sections-recompute-once',
    } as never),
  ),
);
add('createMemorySavedMessage', 'basic', () =>
  snapSafe(() => M.createMemorySavedMessage(['/m.md'])),
);
add('createAgentsKilledMessage', 'basic', () =>
  snapSafe(() => M.createAgentsKilledMessage()),
);
add('createApiMetricsMessage', 'basic', () =>
  snapSafe(() => M.createApiMetricsMessage({ ttftMs: 320, otps: 41.5, turnDurationMs: 2200, toolCount: 3 })),
);
add('createCommandInputMessage', 'basic', () =>
  snapSafe(() => M.createCommandInputMessage('/foo')),
);
add('createCommandInputMessage', 'markdown', () =>
  snapSafe(() => M.createCommandInputMessage('<local-command-stdout>## Context Usage</local-command-stdout>', true)),
);
add('createFoldBoundaryMessage', 'basic', () =>
  snapSafe(() =>
    M.createFoldBoundaryMessage('manual', 1000, '00000000-0000-4000-8000-000000000021' as never),
  ),
);
add('createSystemAPIErrorMessage', 'basic', () =>
  snapSafe(() => M.createSystemAPIErrorMessage('api down' as never)),
);
const CLOSE_USAGE = {
  input_tokens: 1200,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 900,
  output_tokens: 80,
  server_tool_use: { web_fetch_requests: 0, web_search_requests: 0 },
  service_tier: 'standard' as const,
  cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
  inference_geo: null,
  iterations: null,
  speed: null,
  output_tokens_details: null,
};
add('createCloseUsageMessage', 'stored', () =>
  snapSafe(() => M.createCloseUsageMessage({ closeState: 'stored', noteChars: 142, usage: CLOSE_USAGE })),
);
add('createCloseUsageMessage', 'skipped', () =>
  snapSafe(() => M.createCloseUsageMessage({ closeState: 'skipped', noteChars: 9 })),
);
add('createCloseUsageMessage', 'none', () =>
  snapSafe(() => M.createCloseUsageMessage({ closeState: 'none' })),
);

const SKIPPED: Record<string, string> = {
  createThinkingDeadMessage: 'a system row constructor for the dead-thinking mark — its identity rides the response id and block index; pinned by scripts/api/prove-prefix-ledger.ts',
  createThinkingNoteMessage: 'a system row constructor for the preserved-thinking receipt (info for a lawful drop, warning for a rewrite of sent history) — kept on the record, never painted; pinned by scripts/api/prove-thinking-drop-notice.ts',
  handleMessageFromStream: 'needs a live SSE stream context — covered by the turn suites',
  isDroppedLateStreamFrame:
    'behaviorally covered by scripts/permissions/prove-permission-abort-total.ts (late-frame gate)',
};

const runtimeExports = Object.keys(M).filter(
  k => typeof (M as Record<string, unknown>)[k] !== 'undefined',
);
const unaccounted = runtimeExports.filter(k => !covered.has(k) && !(k in SKIPPED));

let failures = 0;
const results: Record<string, unknown> = {};
for (const [name, fn] of Object.entries(cases)) {
  results[name] = snap(fn);
}

if (unaccounted.length) {
  console.log(`  [FAIL] ${unaccounted.length} export(s) neither covered nor skip-listed (add an add(...) case, or a SKIPPED entry with its reason, in scripts/messages/prove-messages-parity.ts, then re-record with --record):`);
  for (const k of unaccounted) console.log(`      - ${k}`);
  failures++;
}

{
  const boundary = CORPUS.boundaries![0] as unknown as { subtype?: string; compactMetadata?: { trigger?: unknown; preTokens?: unknown }; logicalParentUuid?: unknown; uuid?: string; timestamp?: string };
  const shape = (label: string, ok: boolean, detail: string): void => {
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] fixture shape: ${label}${ok ? '' : ' — ' + detail + ' — fix the fixture in scripts/messages/fixtures.ts, or the constructor or reader this label names in src/engine/messages/messages.ts'}`);
    if (!ok) failures++;
  };
  shape('the compact boundary carries a string trigger and a numeric token count', boundary.subtype === 'compact_boundary' && boundary.compactMetadata?.trigger === 'auto' && boundary.compactMetadata?.preTokens === 120_000, JSON.stringify(boundary.compactMetadata));
  shape('the compact boundary names its last pre-compact message by uuid', boundary.logicalParentUuid === '00000000-0000-4000-8000-000000000019', String(boundary.logicalParentUuid));
  shape('the compact boundary keeps its pinned identity', boundary.uuid === '00000000-0000-4000-8000-000000000020' && boundary.timestamp === '2026-01-01T00:00:20.000Z', `${boundary.uuid} ${boundary.timestamp}`);
  const system = CORPUS.system![0] as unknown as { subtype?: string; content?: unknown; level?: unknown; uuid?: string };
  shape('the informational system message carries string content and a level', system.subtype === 'informational' && system.content === 'plain system note' && system.level === 'info', JSON.stringify({ content: system.content, level: system.level }));
  shape('the informational system message keeps its pinned identity', system.uuid === '00000000-0000-4000-8000-000000000030', String(system.uuid));

  type Norm = Record<string, unknown>;
  const produced = (key: string): Norm => {
    const v = results[key];
    shape(`the generator case ${key} was produced by the recorded matrix`, v !== undefined && typeof v === 'object' && v !== null, String(v));
    return (v ?? {}) as Norm;
  };
  const setOf = (v: unknown): string[] => ((v as { '\u00abset\u00bb'?: string[] })?.['\u00abset\u00bb'] ?? []);
  const mapKeys = (v: unknown): string[] => ((v as { '\u00abmap\u00bb'?: [unknown, unknown][] })?.['\u00abmap\u00bb'] ?? []).map(e => String(e[0]));
  const mapGet = (v: unknown, k: string): unknown => ((v as { '\u00abmap\u00bb'?: [unknown, unknown][] })?.['\u00abmap\u00bb'] ?? []).find(e => e[0] === k)?.[1];

  const subagent = produced('buildNestedLookups/toolTurn');
  const subLookups = (subagent.lookups ?? {}) as Norm;
  shape('the subagent lookups over the tool turn index BOTH tool uses by id (a wrong wrapping answers empty maps)', mapKeys(subLookups.toolUseByToolUseID).join(',') === 'toolu_0001,toolu_0002', String(JSON.stringify(subLookups.toolUseByToolUseID)).slice(0, 160));
  const use1 = mapGet(subLookups.toolUseByToolUseID, 'toolu_0001') as Norm | undefined;
  shape('…and the indexed tool use is the real Read block with its input', use1?.name === 'Read' && (use1?.input as Norm | undefined)?.file_path === '/a.ts', JSON.stringify(use1));
  shape('…both results resolved, none in progress', setOf(subLookups.resolvedToolUseIDs).join(',') === 'toolu_0001,toolu_0002' && setOf(subagent.inProgressToolUseIDs).length === 0, `${setOf(subLookups.resolvedToolUseIDs)} / ${setOf(subagent.inProgressToolUseIDs)}`);
  const result2 = mapGet(subLookups.toolResultByToolUseID, 'toolu_0002') as Norm | undefined;
  shape('…and the result row for toolu_0002 is the user tool_result message', result2?.type === 'user' && JSON.stringify(result2?.message).includes('"tool_use_id":"toolu_0002"'), String(JSON.stringify(result2)).slice(0, 160));
  const interrupted = produced('buildNestedLookups/interrupted');
  shape('the interrupted fixture leaves its Bash use in progress (toolu_0003 unresolved)', setOf(interrupted.inProgressToolUseIDs).join(',') === 'toolu_0003' && mapKeys((interrupted.lookups as Norm).toolUseByToolUseID).join(',') === 'toolu_0003', JSON.stringify(interrupted.inProgressToolUseIDs));
  shape('every tool use of the normalized two-block turn is counted', setOf(results['getToolUseIDs/toolTurn']).join(',') === 'toolu_0001,toolu_0002', JSON.stringify(results['getToolUseIDs/toolTurn']));
  shape('the composite turn counts all three tool uses', setOf(results['getToolUseIDs/composite']).join(',') === 'toolu_0001,toolu_0002,toolu_0004', JSON.stringify(results['getToolUseIDs/composite']));
  const counts = produced('countToolCalls/toolTurn');
  shape('countToolCalls counts the assistant messages calling the named tool: one Read message, no Bash message', counts.Read === 1 && counts.Bash === 0, JSON.stringify(counts));
  const countsComposite = produced('countToolCalls/composite');
  shape('…and the composite carries one of each', countsComposite.Read === 1 && countsComposite.Bash === 1, JSON.stringify(countsComposite));
  const success = produced('hasSuccessfulToolCall/toolTurn');
  shape('hasSuccessfulToolCall answers true for the tool that succeeded and false for one never called', success.Read === true && success.Bash === false, JSON.stringify(success));
  const shortIds = results['deriveShortMessageId/composite-map'] as string[];
  shape('deriveShortMessageId parses real uuids to distinct base36 ids, never NaN', Array.isArray(shortIds) && shortIds.length === 26 && shortIds[0] === '1fmss8' && shortIds.every(x => /^[0-9a-z]{1,6}$/.test(x)) && new Set(shortIds).size === shortIds.length, String(JSON.stringify(shortIds)).slice(0, 120));
  const progress = produced('createProgressMessage/basic');
  shape('a progress message carries its tool use, parent and data', progress.type === 'progress' && progress.toolUseID === 'toolu_0009' && progress.parentToolUseID === 'toolu_0008' && (progress.data as Norm | undefined)?.type === 'bash_progress' && (progress.data as Norm | undefined)?.output === 'x', JSON.stringify(progress));
  const systemRow = produced('createSystemMessage/basic');
  shape('the system message constructor answers an informational row with its content and level', systemRow.type === 'system' && systemRow.subtype === 'informational' && systemRow.content === 'note' && systemRow.level === 'info', JSON.stringify(systemRow));
  const fire = produced('createScheduledTaskFireMessage/basic');
  shape('a scheduled-task fire message carries string content under its subtype', fire.subtype === 'scheduled_task_fire' && fire.content === 'daily', JSON.stringify(fire));
  const saved = produced('createMemorySavedMessage/basic');
  shape('a memory-saved message carries the path list itself', saved.subtype === 'memory_saved' && JSON.stringify(saved.writtenPaths) === '["/m.md"]', JSON.stringify(saved.writtenPaths));
  const metrics = produced('createApiMetricsMessage/basic');
  shape('an api-metrics message keeps every metric it was given', metrics.subtype === 'api_metrics' && metrics.ttftMs === 320 && metrics.otps === 41.5 && metrics.turnDurationMs === 2200 && metrics.toolCount === 3, JSON.stringify(metrics));
  const closeStored = produced('createCloseUsageMessage/stored');
  const closeUsage = (closeStored.usage ?? {}) as Norm;
  shape('a close-usage row carries its close state, the note length and the usage the close call billed, under its own subtype', closeStored.type === 'system' && closeStored.subtype === 'close_usage' && closeStored.closeState === 'stored' && closeStored.noteChars === 142 && closeUsage.input_tokens === 1200 && closeUsage.cache_read_input_tokens === 900 && closeUsage.output_tokens === 80, JSON.stringify(closeStored));
  const closeSkipped = produced('createCloseUsageMessage/skipped');
  shape('a close that wrote no note keeps the skipped state and the note length, and carries no usage key when the call billed nothing', closeSkipped.closeState === 'skipped' && closeSkipped.noteChars === 9 && !('usage' in closeSkipped), JSON.stringify(closeSkipped));
  const closeNone = produced('createCloseUsageMessage/none');
  shape('a close with nothing to store is the state alone: no noteChars key, no usage key', closeNone.subtype === 'close_usage' && closeNone.closeState === 'none' && !('noteChars' in closeNone) && !('usage' in closeNone), JSON.stringify(closeNone));
  const threw = Object.keys(results).filter(key => JSON.stringify(results[key]).includes('\u00abthrows\u00bb'));
  shape('no generator case records a throw in place of a value (a wrong-argument call is refused, never enshrined)', threw.length === 0, threw.join(', '));
}

if (RECORD) {
  if (failures > 0) {
    console.log(`  [REFUSED] --record: ${failures} shape/coverage check(s) failed on the generated values — goldens.json left untouched`);
  } else {
    const recorded = RECORD_ONLY.length > 0 ? JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as Record<string, unknown> : results;
    for (const key of RECORD_ONLY) {
      if (!(key in results) || !(key in recorded)) throw new Error(`Unknown existing golden case: ${key}`);
      recorded[key] = results[key];
    }
    writeFileSync(GOLDEN_PATH, JSON.stringify(recorded, null, 1) + '\n');
    console.log(
      `  [RECORDED] ${Object.keys(results).length} golden case(s) → scripts/messages/goldens.json (covered ${covered.size} exports, skipped ${Object.keys(SKIPPED).length})`,
    );
  }
} else {
  if (!existsSync(GOLDEN_PATH)) {
    console.log('  [FAIL] goldens.json missing — run with --record first');
    failures++;
  } else {
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf-8')) as Record<string, unknown>;
    const goldenKeys = Object.keys(golden);
    const currentKeys = Object.keys(results);
    for (const k of goldenKeys) {
      if (!(k in results)) {
        console.log(`  [FAIL] golden case disappeared: ${k} (restore the add(...) case in scripts/messages/prove-messages-parity.ts, or remove the key from scripts/messages/goldens.json on purpose)`);
        failures++;
        continue;
      }
      const a = JSON.stringify(golden[k]);
      const b = JSON.stringify(results[k]);
      if (a !== b) {
        failures++;
        console.log(`  [FAIL] parity broke: ${k} (an unintended change: restore the behavior of this export in src/engine/messages/messages.ts; a deliberate one: re-record with --record-only=${k})`);
        let i = 0;
        while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
        console.log(`      golden:  …${a.slice(Math.max(0, i - 60), i + 90)}…`);
        console.log(`      current: …${b.slice(Math.max(0, i - 60), i + 90)}…`);
      }
    }
    for (const k of currentKeys) {
      if (!(k in golden)) {
        console.log(`  [FAIL] new un-recorded case (re-run --record deliberately): ${k}`);
        failures++;
      }
    }
    if (!failures) {
      console.log(
        `  [PASS] message-pipeline parity: ${goldenKeys.length} golden case(s), ${covered.size}/${runtimeExports.length} exports covered (${Object.keys(SKIPPED).length} skip-listed)`,
      );
    }
  }
}

console.log(failures === 0 ? '✅ MESSAGES PARITY GREEN' : `❌ ${failures} MESSAGES PARITY FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
