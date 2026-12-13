#!/usr/bin/env bun
import '../lib/hermetic.ts'
import accounts from '../../src/commands/accounts/index.ts'
import help from '../../src/commands/help/index.ts'
import pilot from '../../src/commands/computerpilot/index.ts'
import * as draft from '../../src/screen/composer/input-core/pending-input.ts'
import { acceptCommand, type AcceptContext } from '../../src/screen/composer/typeahead/accept.ts'
import { typeaheadKeybindings } from '../../src/screen/composer/typeahead/keys.ts'
import { generateCommandSuggestions } from '../../src/screen/suggestions/commandSuggestions.ts'

const commands = [accounts, help, pilot]
let checks = 0
let failures = 0
function accept(query: string, rendered: string, live: string, navigated: boolean, expected: string, key: 'Return' | 'Tab' | 'Down Return' = 'Return'): void {
  draft.resetPendingInputForTests()
  draft.initOnce({ text: query, mode: 'prompt', pastedContents: {} })
  const list = generateCommandSuggestions(query, commands)
  let index = 0
  draft.edit(live)
  const sent: string[] = []
  let cleared = 0
  const unused = (): never => { throw new Error('a command entered another suggestion path') }
  const context: AcceptContext = {
    atIndex: undefined,
    viaEnter: true,
    currentInput: rendered,
    cursor: rendered.length,
    inputRef: { current: rendered },
    cursorOffsetRef: { current: rendered.length },
    promptGhost: undefined,
    asyncGhostText: null,
    setAsyncGhostText: unused,
    publish: unused,
    runUnifiedFetch: unused,
    rerunLadderForInput: unused,
    mode: 'prompt',
    list,
    commands,
    setInput: draft.edit,
    setCursorOffset: draft.reportCursor,
    userNavigatedRef: { current: navigated },
    clearSuggestions: () => { cleared++ },
    onSubmit: (value: string) => { sent.push(value.trimEnd()) },
  }
  const bindings = typeaheadKeybindings({
    isModalOverlayActive: false,
    hasSuggestionsOrGhost: true,
    inputRef: context.inputRef,
    suggestionsRef: { current: list },
    dismissedForInputRef: { current: null },
    cancelFileFetch: unused,
    cancelChannelFetch: unused,
    clearSuggestions: context.clearSuggestions,
    moveSelection: delta => {
      index += delta
      context.userNavigatedRef.current = true
    },
    acceptSuggestion: (atIndex, viaEnter) => acceptCommand({ ...context, atIndex, viaEnter }, list[index]!),
  })
  if (key === 'Down Return') bindings['autocomplete:next']()
  if (key === 'Tab') bindings['autocomplete:accept']()
  else acceptCommand(context, list[index]!)
  const actual = key === 'Tab' ? draft.text() : sent[0] ?? ''
  const expectedSends = key === 'Tab' || expected === '' ? 0 : 1
  const ok = cleared === 1 && sent.length === expectedSends && actual === expected
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] menu ${query} (${list[index]!.displayText}), rendered ${rendered}, live ${JSON.stringify(live)}, navigated ${context.userNavigatedRef.current}: ${key} ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}, ${sent.length} sent`)
  checks++
  if (!ok) failures++
}

for (const live of ['/help', '/computerpilot', '/computerpilot off', '/a', 'not a command', '']) {
  for (const rendered of ['/', live]) {
    for (const navigated of [false, true]) accept('/', rendered, live, navigated, live)
  }
}
accept('/computerpilot', '/computerpilot', '/computerpilot off', true, '/computerpilot off')
accept('/', '/', '/', false, '/accounts')
accept('/acc', '/acc', '/acc', true, '/accounts')
accept('/help', '/help', '/help', false, '/help')
accept('/hel', '/hel', '/hel', false, '/help')
accept('/hel', '/hel', '/hel', false, '/help ', 'Tab')
accept('/', '/', '/', false, '/computerpilot', 'Down Return')
draft.resetPendingInputForTests()
console.log(`command-return: ${checks} checks, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
