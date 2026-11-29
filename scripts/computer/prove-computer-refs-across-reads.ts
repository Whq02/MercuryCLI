#!/usr/bin/env bun
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish, scratchDir, section } from './computerProofKit.ts'
import { allowEverything, ownerOf, resultOf, toolContext, toolUseTurn } from './computerToolKit.ts'
import type { DesktopDriver } from '../../src/integrations/desktop/driver.ts'

const { ComputerTool } = await import('../../src/tools/computer/ComputerTool.ts')
const { resolveDesktopDriver, resetDesktopDriverForTest } = await import('../../src/integrations/desktop/resolveDriver.ts')
const session = await import('../../src/integrations/desktop/desktopSession.ts')

const bounds = { x: 0, y: 0, width: 800, height: 600 }
type Front = { identity: string; name: string; pid: number; title: string; windowId?: string; bounds: typeof bounds }
const chat: Front = { identity: 'com.example.Chat', name: 'Chat', pid: 4300, title: 'Chat', windowId: '7', bounds }
const windowOf = (children: unknown[], front: Front = chat, title = 'Chat') => ({
  displays: [{ index: 0, id: 'proof', originX: 0, originY: 0, width: 800, height: 600, scale: 2, primary: true }],
  frontmost: { ...front, title },
  cursor: { x: 400, y: 300 },
  lines: ['Chat'],
  tree: [{ role: 'AXWindow', title, focused: true, frame: bounds, children }],
})
const row = (name: string, at: number) => ({
  role: 'AXRow', frame: { x: 0, y: 40 + 60 * at, width: 240, height: 60 }, children: [
    { role: 'AXStaticText', value: name, frame: { x: 10, y: 50 + 60 * at, width: 150, height: 20 } },
    { role: 'AXButton', title: 'Open', frame: { x: 180, y: 55 + 60 * at, width: 50, height: 24 } },
  ],
})
const sceneOf = (names: string[], message = '', front: Front = chat, said: string[] = []) => windowOf([
  { role: 'AXList', title: 'Chats', frame: { x: 0, y: 40, width: 240, height: 560 }, children: names.map(row) },
  { role: 'AXStaticText', value: 'Header: Bravo', frame: { x: 260, y: 40, width: 400, height: 30 } },
  { role: 'AXGroup', title: 'Messages', frame: { x: 260, y: 80, width: 500, height: 440 }, children: said.map((words, at) => ({ role: 'AXStaticText', value: words, frame: { x: 270, y: 90 + 30 * at, width: 400, height: 24 } })) },
  { role: 'AXTextArea', title: 'Message', value: message, frame: { x: 260, y: 540, width: 400, height: 40 } },
  { role: 'AXButton', title: 'Send', frame: { x: 680, y: 540, width: 80, height: 40 } },
], front)
const formOf = (labels: string[], values: string[]) => windowOf([
  { role: 'AXGroup', title: 'Form', frame: { x: 0, y: 40, width: 800, height: 400 }, children: labels.flatMap((label, at) => [
    { role: 'AXStaticText', value: label, frame: { x: 10, y: 50 + 60 * at, width: 100, height: 20 } },
    { role: 'AXTextField', value: values[at] ?? '', frame: { x: 120, y: 50 + 60 * at, width: 300, height: 24 } },
  ]) },
  { role: 'AXButton', title: 'Submit', frame: { x: 120, y: 260, width: 80, height: 30 } },
])
const todoOf = (items: string[]) => windowOf([
  { role: 'AXList', title: 'To do', frame: { x: 0, y: 40, width: 600, height: 400 }, children: items.map((item, at) => ({
    role: 'AXRow', frame: { x: 0, y: 40 + 50 * at, width: 600, height: 50 }, children: [
      { role: 'AXTextField', value: item, frame: { x: 10, y: 50 + 50 * at, width: 400, height: 24 } },
      { role: 'AXButton', title: 'Delete', frame: { x: 440, y: 50 + 50 * at, width: 70, height: 24 } },
    ],
  })) },
])
type Mail = [string, string, string]
const mailOf = (mails: Mail[]) => windowOf([
  { role: 'AXTable', title: 'Inbox', frame: { x: 0, y: 40, width: 800, height: 400 }, children: mails.map(([from, subject, day], at) => ({
    role: 'AXRow', frame: { x: 0, y: 40 + 40 * at, width: 800, height: 40 }, children: [
      { role: 'AXCheckBox', title: 'Select', frame: { x: 10, y: 50 + 40 * at, width: 20, height: 20 } },
      { role: 'AXButton', title: 'Not starred', frame: { x: 40, y: 50 + 40 * at, width: 20, height: 20 } },
      { role: 'AXStaticText', value: from, frame: { x: 70, y: 50 + 40 * at, width: 120, height: 20 } },
      { role: 'AXButton', title: subject, frame: { x: 200, y: 50 + 40 * at, width: 400, height: 20 } },
      { role: 'AXStaticText', value: day, frame: { x: 620, y: 50 + 40 * at, width: 50, height: 20 } },
    ],
  })) },
])
const parcel: Mail = ['Amazon', 'Your order has shipped', 'Thu']
const inbox: Mail[] = [['Lee', 'Invoice 1043', 'Fri'], parcel, parcel, parcel, ['Ana', 'Plans for Sunday', 'Wed'], ['Bank', 'Statement ready', 'Tue'], ['Mum', 'Photos', 'Mon']]
const block = (name: string, at: number, filler = 0) => ({
  role: 'AXGroup', frame: { x: 0, y: 40 + 100 * at, width: 800, height: 100 }, children: [
    { role: 'AXStaticText', value: `${name} says`, frame: { x: 10, y: 50 + 100 * at, width: 300, height: 20 } },
    { role: 'AXButton', title: 'Reply', frame: { x: 700, y: 50 + 100 * at, width: 60, height: 24 } },
    ...Array.from({ length: filler }, () => ({ role: 'AXGroup', frame: { x: 0, y: 40 + 100 * at, width: 800, height: 100 } })),
  ],
})
const feedOf = (names: string[], fillers: number[], search = '') => windowOf([
  { role: 'AXTextField', title: 'Search', value: search, frame: { x: 10, y: 8, width: 300, height: 24 } },
  { role: 'AXGroup', title: 'Feed', frame: bounds, children: names.map((name, at) => block(name, at, fillers[at] ?? 0)) },
])
const viewOf = (title: string, at: number, buttons: string[]) => windowOf([{ role: 'AXWebArea', title, frame: bounds, children: [
  { role: 'AXToolbar', frame: { x: 0, y: at, width: 800, height: 40 }, children: buttons.map((name, nth) => ({ role: 'AXButton', title: name, frame: { x: 10 + 90 * nth, y: at + 6, width: 80, height: 28 } })) },
  { role: 'AXStaticText', value: title, frame: { x: 10, y: 200, width: 600, height: 20 } },
] }], chat, title)
const scenePath = join(scratchDir('refs-across-reads'), 'scene.json')
let driver: DesktopDriver & { acts: { act: string; detail: Record<string, unknown> }[] }
const show = (scene: unknown) => {
  writeFileSync(scenePath, JSON.stringify(scene))
  process.env.MERCURY_DESKTOP_FAKE_SCENE = scenePath
  resetDesktopDriverForTest()
  const resolved = resolveDesktopDriver()
  if (resolved.state !== 'ok') throw new Error(resolved.note)
  driver = resolved.driver as typeof driver
}
show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
const context = toolContext()
session.forgetDesktopOwner(ownerOf(context))
let serial = 0
const call = async (input: Record<string, unknown>) => resultOf(await ComputerTool.call(input as never, context, allowEverything, toolUseTurn(`refs-${++serial}`, 'Computer', input) as never))
const refsOf = (result: string, rows: RegExp) => [...result.matchAll(rows)].map(match => Number(match[1]))
const find = async (target: Record<string, unknown>, rows: RegExp) => refsOf((await call({ action: 'find', target })).result, rows)
const clicks = () => driver.acts.filter(act => act.act === 'click').map(act => JSON.stringify(act.detail.at))
const at = (x: number, y: number) => JSON.stringify({ x, y })
const click = async (ref: number) => {
  const answer = await call({ action: 'click', ref, capture: false })
  return { ...answer, first: answer.result.split('\n')[0] ?? '', landed: clicks().at(-1) ?? 'nothing', told: `${answer.result.split('\n')[0]} · clicked ${clicks().at(-1) ?? 'nothing'}` }
}
const BRAVO = /\[(\d+)\] AXStaticText "Bravo"/g
const OPEN = /\[(\d+)\] AXButton "Open"/g
const BOX = /\[(\d+)\] AXTextArea "Message"/g
const SEND = /\[(\d+)\] AXButton "Send"/g
const DELETE = /\[(\d+)\] AXButton "Delete"/g
const ONE = /\[(\d+)\] AXStaticText "One says"/g
const CHANGED = 'its row or the rows around it changed since the tree was read'
const GONE = 'no element of the latest tree matches it now'
const LAW = 'src/tools/computer/screenMap.ts, refRows'
const refused = (answer: Awaited<ReturnType<typeof click>>, ref: number, words: string): boolean => answer.outcome === 'failed' && answer.first.includes(`ref:${ref}: ${words}`) && clicks().length === 0

section('§1 a ref older than a later read is no longer dead: it acts while every title and value of its window reads as it did')
{
  const box = (await find({ role: 'AXTextArea', name: 'Message' }, BOX))[0]!
  const header = await call({ action: 'find', target: { role: 'AXStaticText', text: 'Header' } })
  check('the second read numbers the header', header.outcome === 'succeeded' && /\[\d+\] AXStaticText "Header: Bravo"/.test(header.result), header.result)
  const clicked = await click(box)
  check('the session pattern: the first ref still lands on the message box after the second read', clicked.outcome === 'succeeded' && clicked.landed === at(460, 560), `${clicked.told} — a ref outlives a later read of its window: ${LAW}`)
  await call({ action: 'tree' })
  const again = await click(box)
  check('…and after a whole tree read as well', again.outcome === 'succeeded' && again.landed === at(460, 560), again.told)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie'], 'hello'))
  const typed = await click(box)
  check("text typed into the box retires the box's own old ref: a field's value is its own text, since by text a field typed into and another field in its place cannot be told apart", refused(typed, box, GONE), `${typed.told} — a field's own value counts: src/tools/computer/screenMap.ts, treeRefRows`)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const send = (await find({ role: 'AXButton', name: 'Send' }, SEND))[0]!
  await find({ role: 'AXTextArea', name: 'Message' }, BOX)
  const held = await click(send)
  check('Send, a read since and nothing changed: clicked by its old ref', held.outcome === 'succeeded' && held.landed === at(720, 560), held.told)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie'], 'hello'))
  const beside = await click(send)
  check("its price: text typed into the box beside it retires Send's old ref, in 1.1.1's sentence (a neighbour's value counts)", refused(beside, send, GONE), beside.told)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie'], '', chat, ['one']))
  const composer = (await find({ role: 'AXTextArea', name: 'Message' }, BOX))[0]!
  await find({ role: 'AXButton', name: 'Send' }, SEND)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie'], '', chat, ['one', 'two']))
  const arrived = await click(composer)
  check("its price: a message arriving above the box retires the box's old ref, though the box stands where it stood", refused(arrived, composer, GONE), `${arrived.told} — text is not identity: an old ref stands only in a window that reads as it was read: ${LAW}`)
}

section('§2 a ref never follows: a row that moved, and a namesake standing elsewhere, are refused with a read between and with none')
{
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const older = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  await call({ action: 'tree' })
  show(sceneOf(['Charlie', 'Alpha', 'Bravo']))
  const moved = await click(older)
  check("a chat name, a read since, the list reordered at the same length: refused in 1.1.1's sentence, neither Alpha in its place nor Bravo two rows down is clicked", refused(moved, older, GONE), `${moved.told} — the element at its place must be the one that was read: ${LAW}`)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const latest = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  show(sceneOf(['Charlie', 'Alpha', 'Bravo']))
  const unread = await click(latest)
  check('the same with no read between: refused with its reason', refused(unread, latest, CHANGED), `${unread.told} — its own text and the text around it both read differently: ${LAW}`)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const before = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  await find({ role: 'AXTextArea', name: 'Message' }, BOX)
  show(sceneOf(['Delta', 'Alpha', 'Bravo', 'Charlie']))
  const arrived = await click(before)
  check('a row arriving on top, a read since: refused, nothing clicked', refused(arrived, before, GONE), arrived.told)
  for (const between of [false, true]) {
    const words = between ? 'a read between' : 'no read between'
    show(viewOf('Draft: lunch on Friday', 40, ['Send', 'Delete']))
    const draft = (await find({ role: 'AXButton', name: 'Delete' }, DELETE))[0]!
    if (between) await call({ action: 'tree' })
    show(viewOf('Contract, signed copy', 540, ['Reply', 'Delete']))
    const elsewhere = await click(draft)
    check(`${words}: a draft's Delete is read and the window turns to an opened mail with its own Delete: refused, nothing clicked`, refused(elsewhere, draft, GONE), elsewhere.told)
    show(mailOf([['Lee', 'Invoice 1043', 'Fri'], ['Ana', 'Plans for Sunday', 'Wed'], ['Bank', 'Statement ready', 'Tue']]))
    const invoice = (await find({ role: 'AXButton', name: 'Invoice 1043' }, /\[(\d+)\] AXButton "Invoice 1043"/g))[0]!
    if (between) await call({ action: 'tree' })
    show(mailOf([['Ana', 'Plans for Sunday', 'Wed'], ['Mallory', 'Invoice 1043', 'Sat'], ['Bank', 'Statement ready', 'Tue']]))
    const namesake = await click(invoice)
    check(`${words}: the mail Invoice 1043 from Lee is archived and one of that subject from another sender stands a row down: refused, nothing clicked`, refused(namesake, invoice, GONE), namesake.told)
    const noId: Front = { identity: 'chat.exe', name: 'Chat', pid: 5200, title: 'Chat', bounds }
    show(windowOf(sceneOf([]).tree[0]!.children, noId, 'Alice — Chat'))
    const alice = (await find({ role: 'AXButton', name: 'Send' }, SEND))[0]!
    if (between) await call({ action: 'tree' })
    show(windowOf(sceneOf([]).tree[0]!.children, noId, 'Bob — Chat'))
    const bob = await click(alice)
    check(`${words}: where the system gives a window no id, Send of one window is read and another window of that process stands at the same bounds: refused, nothing clicked`, refused(bob, alice, GONE), bob.told)
  }
}

section('§3 a ref of the latest read acts as on 1.1.1 unless its own text and the text around it both read differently')
{
  const labels = ['First', 'Last', 'Email']
  show(formOf(labels, []))
  const fields = refsOf((await call({ action: 'tree' })).result, /\[(\d+)\] AXTextField/g)
  check('one read numbers three fields that carry no title of their own', fields.length === 3, fields.join(' '))
  const landed: string[] = []
  for (const [nth, typed] of [[], ['Ada'], ['Ada', 'Lovelace']].entries()) {
    show(formOf(labels, typed))
    const clicked = await click(fields[nth]!)
    landed.push(`${clicked.outcome} ${clicked.landed}`)
  }
  check('a form is filled by the refs of one read: each field takes its click after text was typed into the one before', landed.join(' · ') === [62, 122, 182].map(y => `succeeded ${at(270, y)}`).join(' · '), landed.join(' · '))
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const bravo = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  show(sceneOf(['Alpha', 'Bravo · typing…', 'Charlie']))
  const renamed = await click(bravo)
  check('a row whose own words change in place, nothing around it moved: its ref clicks it, as on 1.1.1', renamed.outcome === 'succeeded' && renamed.landed === at(85, 120), renamed.told)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const left = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  show(sceneOf(['Alpha', 'Charlie', 'Delta']))
  const taken = await click(left)
  check('Bravo left the window and Charlie stands in its place: refused with its reason', refused(taken, left, CHANGED), taken.told)
  show(sceneOf(['Alpha', 'Bravo', 'Bravo', 'Delta']))
  const twin = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  const own = await click(twin)
  check('two rows of the same text: with the list as read the first one clicks its own row', own.outcome === 'succeeded' && own.landed === at(85, 120), own.told)
  show(sceneOf(['Delta', 'Alpha', 'Bravo', 'Bravo']))
  const replaced = await click(twin)
  check('…and with the list reordered so that Alpha stands in its place: refused with its reason', refused(replaced, twin, CHANGED), replaced.told)
  show(todoOf(['Buy milk', 'Call the bank', 'Book the dentist']))
  const remove = (await find({ role: 'AXButton', name: 'Delete' }, DELETE))[1]!
  show(todoOf(['Buy milk', 'Call the bank today', 'Book the dentist']))
  const edited = await click(remove)
  check("text typed into a row's own field leaves the row's look-alike button on its ref, as on 1.1.1", edited.outcome === 'succeeded' && edited.landed === at(475, 112), edited.told)
}

section('§4 an older ref among look-alikes: every title and value counts, a neighbouring field\'s and the element\'s own')
{
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const open = (await find({ role: 'AXButton', name: 'Open' }, OPEN))[1]!
  await call({ action: 'tree' })
  const held = await click(open)
  check("nothing moved since: the Bravo row's Open is clicked by its old ref", held.outcome === 'succeeded' && held.landed === at(205, 127), held.told)
  show(todoOf(['Buy milk', 'Call the bank', 'Book the dentist']))
  const remove = (await find({ role: 'AXButton', name: 'Delete' }, DELETE))[1]!
  await call({ action: 'tree' })
  show(todoOf(['Call the bank', 'Book the dentist', 'Buy milk']))
  const reordered = await click(remove)
  check("a to-do list of text fields reordered at the same length: the old ref of the second row's Delete is refused in 1.1.1's sentence", refused(reordered, remove, GONE), `${reordered.told} — a neighbour's value is counted: src/tools/computer/screenMap.ts, textsOf`)
  show(mailOf(inbox))
  const star = (await find({ role: 'AXButton', name: 'Not starred' }, /\[(\d+)\] AXButton "Not starred"/g))[2]!
  await find({ role: 'AXButton', name: 'Invoice 1043' }, /\[(\d+)\] AXButton "Invoice 1043"/g)
  const kept = await click(star)
  check('three mails that read alike: with the list as read the star of the second is clicked by its old ref', kept.outcome === 'succeeded' && kept.landed === at(50, 140), kept.told)
  show(mailOf([...inbox.slice(1), ['Older', 'Receipt 8', 'Mon']]))
  const shifted = await click(star)
  check('the top mail archived and an older one loaded below, so the third alike mail stands where the second was: the old ref is refused', refused(shifted, star, GONE), `${shifted.told} — rows that read alike are told apart only by the rest of the window: src/tools/computer/screenMap.ts, textsOf`)
  const labels = ['First', 'Last', 'Email']
  show(formOf(labels, []))
  const early = refsOf((await call({ action: 'tree' })).result, /\[(\d+)\] AXTextField/g)
  await find({ role: 'AXButton', name: 'Submit' }, /\[(\d+)\] AXButton "Submit"/g)
  show(formOf(labels, ['Ada']))
  const itself = await click(early[0]!)
  check('a field with no title, text typed into it and a read since: its old ref is refused', refused(itself, early[0]!, GONE), `${itself.told} — a field's own value counts: src/tools/computer/screenMap.ts, treeRefRows`)
  const beside = await click(early[1]!)
  check("…and the old ref of the field beside it is refused: a neighbour's value counts", beside.outcome === 'failed' && beside.first.includes(`ref:${early[1]}: ${GONE}`), beside.told)
  show(sceneOf(['Alpha', 'Bravo', 'Bravo', 'Delta']))
  const first = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  await call({ action: 'tree' })
  show(sceneOf(['Alpha', 'Bravo', 'Charlie', 'Delta']))
  const widowed = await click(first)
  check('two Bravos at the read, one at the act standing where the first stood: which of the two it is cannot be known, refused', refused(widowed, first, GONE), widowed.told)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const single = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  await call({ action: 'tree' })
  show(sceneOf(['Alpha', 'Bravo', 'Bravo']))
  const doubled = await click(single)
  check('one Bravo at the read, a second standing below it at the act: refused', refused(doubled, single, GONE), doubled.told)
}

section('§5 on a cut walk: an older ref wants every text of the part walked as read, a latest one keeps the rule 1.1.1 has there')
{
  show(feedOf(['One', 'Two', 'Three'], [0, 0, 2100]))
  const listed = await call({ action: 'find', target: { role: 'AXStaticText', text: 'One says' } })
  const one = refsOf(listed.result, ONE)[0]!
  check('the walk is cut inside the third block, and "One says" stands once in the part walked', Number.isInteger(one) && listed.result.includes('truncated:'), listed.result.slice(0, 300))
  show(feedOf(['Two', 'One', 'Three'], [0, 0, 2100]))
  const swapped = await click(one)
  check('latest read, the first two blocks swapped: refused with its reason', refused(swapped, one, CHANGED), swapped.told)
  show(feedOf(['One', 'Two', 'Three'], [0, 0, 2100]))
  const early = refsOf((await call({ action: 'find', target: { role: 'AXStaticText', text: 'One says' } })).result, ONE)[0]!
  await call({ action: 'find', target: { role: 'AXButton', name: 'Reply' } })
  const still = await click(early)
  check('a read since and nothing moved: the old ref clicks it', still.outcome === 'succeeded' && still.landed === at(160, 60), still.told)
  show(feedOf(['One', 'Two', 'Four'], [0, 0, 2100]))
  const elsewhere = await click(early)
  check('a read since, it stands where it stood and a text further down reads differently: refused', refused(elsewhere, early, GONE), elsewhere.told)
  show(feedOf(['One', 'Two', 'Three'], [0, 0, 2100]))
  const part = refsOf((await call({ action: 'find', target: { role: 'AXStaticText', text: 'One says' } })).result, ONE)[0]!
  await call({ action: 'find', target: { role: 'AXButton', name: 'Reply' } })
  show(feedOf(['One', 'Two', 'Four'], [0, 0, 0]))
  const whole = await click(part)
  check('read on a cut walk and acted on a whole one, a text further down reading differently: refused', refused(whole, part, GONE), whole.told)
  show(feedOf(['One', 'Two', 'Three'], [0, 0, 0]))
  const all = refsOf((await call({ action: 'find', target: { role: 'AXStaticText', text: 'One says' } })).result, ONE)[0]!
  await call({ action: 'find', target: { role: 'AXButton', name: 'Reply' } })
  show(feedOf(['One', 'Two', 'Four'], [0, 0, 2100]))
  const cut = await click(all)
  check('read on a whole walk and acted on a cut one, a text further down reading differently: refused', refused(cut, all, GONE), cut.told)
  show(feedOf(['One', 'Two', 'Three'], [0, 0, 2100]))
  const search = (await find({ role: 'AXTextField', name: 'Search' }, /\[(\d+)\] AXTextField "Search"/g))[0]!
  show(feedOf(['One', 'Two', 'Three'], [0, 0, 2100], 'cats'))
  const searched = await click(search)
  check('a field on a cut walk, text typed into it: its ref of the latest read is refused with its reason, as on 1.1.1', refused(searched, search, CHANGED), `${searched.told} — on a cut walk a row is held to its own value and the texts around it: src/tools/computer/screenMap.ts, treeRefRows`)
}

section('§5b a column of eight cells, fields with no title: a cell that took another\'s place is never clicked by a cut walk\'s ref or by an earlier read\'s')
{
  const sheetOf = (values: string[], notes: number) => windowOf([
    { role: 'AXGroup', title: 'Column A', frame: { x: 30, y: 50, width: 200, height: 260 }, children: values.map((value, nth) => ({ role: 'AXTextField', value, frame: { x: 40, y: 60 + 30 * nth, width: 120, height: 24 } })) },
    { role: 'AXGroup', title: 'Notes', frame: { x: 300, y: 50, width: 480, height: 500 }, children: Array.from({ length: notes }, (_, nth) => ({ role: 'AXStaticText', value: `note ${nth}`, frame: { x: 310, y: 60, width: 400, height: 16 } })) },
  ])
  const CELL = /\[(\d+)\] AXTextField/g
  const zeros = ['0', '0', '0', '0', '1', '1', '1', '1']
  const scrolled = ['0', '0', '0', '1', '1', '1', '1', '1']
  const fourth = async (before: string[], after: string[], notes: number, between: boolean) => {
    show(sheetOf(before, notes))
    const listed = await call({ action: 'find', target: { role: 'AXTextField' } })
    const ref = refsOf(listed.result, CELL)[3]!
    if (between) await call({ action: 'find', target: { role: 'AXStaticText', text: 'note 0' } })
    show(sheetOf(after, notes))
    return { ref, cut: listed.result.includes('truncated:'), answer: await click(ref) }
  }
  const moved = await fourth(zeros, scrolled, 2100, false)
  check('a walk too long to be read whole; the column scrolls one row, so a cell holding 1 stands where the fourth (0) stood, the three texts either side reading as before: the fourth cell\'s ref of the latest read is refused, nothing clicked', moved.cut && refused(moved.answer, moved.ref, CHANGED), `${moved.answer.told} — on a cut walk a field's own value is counted, as on 1.1.1: src/tools/computer/screenMap.ts, treeRefRows`)
  const both = await fourth(['0', '0', '0', '0', '1', '2', '3', '4'], ['0', '0', '0', '1', '2', '3', '4', '5'], 2100, false)
  check('the same with a neighbour reading differently as well: refused', both.cut && refused(both.answer, both.ref, CHANGED), both.answer.told)
  const typedInto = await fourth(zeros, ['0', '0', '0', '7', '1', '1', '1', '1'], 2100, false)
  check('a cut walk, nothing scrolls, text typed into the fourth cell: refused too, for by text the two cannot be told apart', typedInto.cut && refused(typedInto.answer, typedInto.ref, CHANGED), typedInto.answer.told)
  const wholeBoth = await fourth(['0', '0', '0', '0', '1', '2', '3', '4'], ['0', '0', '0', '1', '2', '3', '4', '5'], 1, false)
  check('the walk whole, the latest read: the column scrolls one row and the cells below read differently, so the fourth cell\'s own value and the texts around it both changed: refused with its reason', !wholeBoth.cut && refused(wholeBoth.answer, wholeBoth.ref, CHANGED), `${wholeBoth.answer.told} — a field with no title is told by its value: src/tools/computer/screenMap.ts, nameOf`)
  const wholeTyped = await fourth(zeros, ['0', '0', '0', '7', '1', '1', '1', '1'], 1, false)
  check('the walk whole, the latest read, text typed into the fourth cell and nothing around it changed: its ref still clicks it, as on 1.1.1', wholeTyped.answer.outcome === 'succeeded' && wholeTyped.answer.landed === at(100, 162), wholeTyped.answer.told)
  const wholeTwo = await fourth(zeros, ['0', '0', '0', '7', '8', '1', '1', '1'], 1, false)
  check('…and its price: text typed into the fourth cell and into the one below it retires the fourth cell\'s ref of the latest read', refused(wholeTwo.answer, wholeTwo.ref, CHANGED), wholeTwo.answer.told)
  const earlier = await fourth(zeros, scrolled, 1, true)
  check('the walk whole and a read since; the column scrolls one row and every other title and value of the window reads as before: the earlier read\'s ref of the fourth cell is refused, nothing clicked', !earlier.cut && refused(earlier.answer, earlier.ref, GONE), `${earlier.answer.told} — an older ref is held to every title and value, its own included: src/tools/computer/screenMap.ts, treeRefRows`)
  const earlierTyped = await fourth(zeros, ['0', '0', '0', '7', '1', '1', '1', '1'], 1, true)
  check('…and its price: text typed into the fourth cell retires that cell\'s own earlier ref', !earlierTyped.cut && refused(earlierTyped.answer, earlierTyped.ref, GONE), earlierTyped.answer.told)
}

section('§6 refs belong to one window, and the newest 2,000 are kept')
{
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const box = (await find({ role: 'AXTextArea', name: 'Message' }, BOX))[0]!
  show(sceneOf(['Alpha', 'Bravo', 'Charlie'], '', { ...chat, windowId: '8' }))
  const elsewhere = await click(box)
  check("another window's tree never resolves this window's ref", refused(elsewhere, box, GONE), elsewhere.told)
  show(sceneOf(Array.from({ length: 220 }, (_, nth) => `Chat ${nth}`)))
  const reads: number[] = []
  for (let nth = 0; nth < 7; nth++) reads.push(refsOf((await call({ action: 'tree', all: true })).result, /\[(\d+)\] AXStaticText "Chat 7"/g)[0]!)
  const forgotten = await click(reads[0]!)
  const remembered = await click(reads[3]!)
  check('seven reads of 400 rows each: a ref of the first is forgotten and refused, a ref of the fourth still clicks its row', reads[1]! - reads[0]! === 400 && forgotten.outcome === 'failed' && forgotten.first.includes(`ref:${reads[0]}: ${GONE}`) && remembered.outcome === 'succeeded' && remembered.landed === at(85, 480), `${forgotten.told} | ${remembered.told} | refs ${reads.join(' ')}`)
}

finish('prove-computer-refs-across-reads')
