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
const chat = { identity: 'com.example.Chat', name: 'Chat', pid: 4300, title: 'Chat', windowId: '7', bounds }
const windowOf = (children: unknown[], front = chat, title = 'Chat') => ({
  displays: [{ index: 0, id: 'proof', originX: 0, originY: 0, width: 800, height: 600, scale: 2, primary: true }],
  frontmost: front,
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
const sceneOf = (names: string[], message = '', front = chat, said: string[] = []) => windowOf([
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
const mailOf = (mails: Array<[string, string, string]>) => windowOf([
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
const parcel: [string, string, string] = ['Amazon', 'Your order has shipped', 'Thu']
const inbox: Array<[string, string, string]> = [['Lee', 'Invoice 1043', 'Fri'], parcel, parcel, parcel, ['Ana', 'Plans for Sunday', 'Wed'], ['Bank', 'Statement ready', 'Tue'], ['Mum', 'Photos', 'Mon']]
const block = (name: string, at: number, filler = 0) => ({
  role: 'AXGroup', frame: { x: 0, y: 40 + 100 * at, width: 800, height: 100 }, children: [
    { role: 'AXStaticText', value: `${name} says`, frame: { x: 10, y: 50 + 100 * at, width: 300, height: 20 } },
    { role: 'AXButton', title: 'Reply', frame: { x: 700, y: 50 + 100 * at, width: 60, height: 24 } },
    ...Array.from({ length: filler }, () => ({ role: 'AXGroup', frame: { x: 0, y: 40 + 100 * at, width: 800, height: 100 } })),
  ],
})
const feedOf = (names: string[], fillers: number[]) => windowOf([{ role: 'AXGroup', title: 'Feed', frame: bounds, children: names.map((name, at) => block(name, at, fillers[at] ?? 0)) }])
const pageOf = (unread: number, names: string[]) => windowOf([{ role: 'AXWebArea', title: `(${unread}) Chats`, frame: bounds, children: [{ role: 'AXList', title: 'Chats', frame: { x: 0, y: 40, width: 240, height: 560 }, children: names.map(row) }] }], chat, `(${unread}) Chats — Browser`)
const viewOf = (title: string, bar: string, at: number, buttons: string[]) => windowOf([{ role: 'AXWebArea', title, frame: bounds, children: [
  { role: 'AXToolbar', title: bar, frame: { x: 0, y: at, width: 800, height: 40 }, children: buttons.map((name, nth) => ({ role: 'AXButton', title: name, frame: { x: 10 + 90 * nth, y: at + 6, width: 80, height: 28 } })) },
  { role: 'AXStaticText', value: title, frame: { x: 10, y: 200, width: 600, height: 20 } },
] }], chat, title)
const shelf = (title: string, at: number, names: string[]) => ({ role: 'AXList', title, frame: { x: 0, y: 40 + 240 * at, width: 300, height: 220 }, children: names.map((name, nth) => ({ role: 'AXButton', title: name, frame: { x: 10, y: 50 + 240 * at + 40 * nth, width: 200, height: 28 } })) })
const shelvesOf = (recent: string[], pinned: string[]) => windowOf([shelf('Recent', 0, recent), shelf('Pinned', 1, pinned)])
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
const CHANGED = 'its row or the rows around it changed since the tree was read'
const GONE = 'no element of the latest tree matches it now'
const LAW = 'src/tools/computer/screenMap.ts, refRows'

section('§1 the session pattern: find the message box, find the header, then click the box by its first ref')
{
  const box = (await find({ role: 'AXTextArea', name: 'Message' }, BOX))[0]!
  const header = await call({ action: 'find', target: { role: 'AXStaticText', text: 'Header' } })
  check('the second read numbers the header', header.outcome === 'succeeded' && /\[\d+\] AXStaticText "Header: Bravo"/.test(header.result), header.result)
  const clicked = await click(box)
  check('the first ref still lands on the message box after the second read', clicked.outcome === 'succeeded' && clicked.landed === at(460, 560), `${clicked.told} — a ref outlives a later read of its window: ${LAW}`)
  await call({ action: 'tree' })
  const again = await click(box)
  check('…and after a whole tree read as well', again.outcome === 'succeeded' && again.landed === at(460, 560), again.told)
}

section('§2 an element whose own text is the only one of its kind in the window is followed wherever it now stands')
{
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const older = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  await call({ action: 'tree' })
  show(sceneOf(['Charlie', 'Alpha', 'Bravo']))
  const moved = await click(older)
  check('a chat name with no title, a read since, the list reordered at the same length: the old ref clicks Bravo where it now stands, never the row that took its place', moved.outcome === 'succeeded' && moved.landed === at(85, 180), `${moved.told} — a ref is the element it was read as, not a place: ${LAW}`)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const latest = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  show(sceneOf(['Charlie', 'Alpha', 'Bravo']))
  const unread = await click(latest)
  check('the same with no read between the ref and the reorder', unread.outcome === 'succeeded' && unread.landed === at(85, 180), unread.told)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const before = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  await find({ role: 'AXTextArea', name: 'Message' }, BOX)
  show(sceneOf(['Delta', 'Alpha', 'Bravo', 'Charlie']))
  const arrived = await click(before)
  check('a row arriving on top, so the list is one longer: the old ref clicks Bravo one row down', arrived.outcome === 'succeeded' && arrived.landed === at(85, 180), arrived.told)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie'], '', chat, ['one']))
  const box = (await find({ role: 'AXTextArea', name: 'Message' }, BOX))[0]!
  await find({ role: 'AXButton', name: 'Send' }, /\[(\d+)\] AXButton "Send"/g)
  show(sceneOf(['Charlie', 'Alpha', 'Bravo'], 'hello', chat, ['one', 'two', 'three', 'four']))
  const typed = await click(box)
  check('a field is named by its title, never its value: text typed into it and three messages arriving above leave its old ref on the box', typed.outcome === 'succeeded' && typed.landed === at(460, 560), typed.told)
  show(pageOf(1, ['Alpha', 'Bravo', 'Charlie']))
  const paged = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  await call({ action: 'tree' })
  show(pageOf(2, ['Charlie', 'Alpha', 'Bravo']))
  const counted = await click(paged)
  check("the window's own title and the page's change with the list (an unread count): Bravo is followed all the same", counted.outcome === 'succeeded' && counted.landed === at(85, 180), `${counted.told} — the window and the page are no part of where an element stands: src/tools/computer/screenMap.ts, containersOf`)
}

section('§3 a text that was the only one and is no longer, gone or standing twice, is followed nowhere: its ref is judged where it stood')
{
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const latest = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  show(sceneOf(['Alpha', 'Charlie', 'Delta']))
  const taken = await click(latest)
  check('Bravo left the window and Charlie stands in its place: a ref of the latest read is refused with its reason', taken.outcome === 'failed' && taken.first.includes(`ref:${latest}: ${CHANGED}`) && clicks().length === 0, `${taken.told} — its own text and the text around it both read differently: ${LAW}`)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const older = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  await call({ action: 'tree' })
  show(sceneOf(['Alpha', 'Charlie', 'Delta']))
  const stale = await click(older)
  check('the same with a read between: refused in the sentence 1.1.1 gives an old ref', stale.outcome === 'failed' && stale.first.includes(`ref:${older}: ${GONE}`) && clicks().length === 0, stale.told)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const once = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  show(sceneOf(['Bravo', 'Charlie', 'Bravo']))
  const twice = await click(once)
  check('Bravo stands twice after the change and Charlie stands in its place: neither Bravo is picked, the ref is refused with its reason', twice.outcome === 'failed' && twice.first.includes(`ref:${once}: ${CHANGED}`) && clicks().length === 0, `${twice.told} — a name that stands twice is followed by nobody: ${LAW}`)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const first = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  await call({ action: 'tree' })
  show(sceneOf(['Charlie', 'Bravo', 'Bravo']))
  const doubled = await click(first)
  check("the same with a read between, a Bravo standing where the first stood: refused in 1.1.1's sentence, nothing clicked", doubled.outcome === 'failed' && doubled.first.includes(`ref:${first}: ${GONE}`) && clicks().length === 0, doubled.told)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const kept = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  show(sceneOf(['Bravo', 'Bravo', 'Charlie']))
  const stayed = await click(kept)
  check('a second Bravo appears above while the first stands where it was, its own text as read: a ref of the latest read clicks it there, as on 1.1.1', stayed.outcome === 'succeeded' && stayed.landed === at(85, 120), stayed.told)
  show(viewOf('Draft: lunch on Friday', 'Draft', 40, ['Send', 'Delete']))
  const draft = (await find({ role: 'AXButton', name: 'Delete' }, /\[(\d+)\] AXButton "Delete"/g))[0]!
  show(viewOf('Contract, signed copy', 'Message', 540, ['Reply', 'Delete']))
  const elsewhere = await click(draft)
  check("the window turns to another view whose own Delete stands in another toolbar: the draft's Delete is never that one, the ref is refused and nothing is clicked", elsewhere.outcome === 'failed' && elsewhere.first.includes(`ref:${draft}: ${GONE}`) && clicks().length === 0, `${elsewhere.told} — an element is followed only under the containers it stood in: src/tools/computer/screenMap.ts, containersOf`)
  show(viewOf('Draft: lunch on Friday', 'Draft', 40, ['Send', 'Delete']))
  const drafted = (await find({ role: 'AXButton', name: 'Delete' }, /\[(\d+)\] AXButton "Delete"/g))[0]!
  await find({ role: 'AXButton', name: 'Send' }, /\[(\d+)\] AXButton "Send"/g)
  show(viewOf('Contract, signed copy', 'Message', 540, ['Reply', 'Delete']))
  const turned = await click(drafted)
  check('the same with a read between', turned.outcome === 'failed' && turned.first.includes(`ref:${drafted}: ${GONE}`) && clicks().length === 0, turned.told)
  show(shelvesOf(['Alpha', 'Bravo'], ['Zulu']))
  const alpha = (await find({ role: 'AXButton', name: 'Alpha' }, /\[(\d+)\] AXButton "Alpha"/g))[0]!
  show(shelvesOf(['Bravo'], ['Alpha', 'Zulu']))
  const shelved = await click(alpha)
  check('its price: a row that moves to another named list of the window is not followed there either, and is refused', shelved.outcome === 'failed' && shelved.first.includes(`ref:${alpha}: ${GONE}`) && clicks().length === 0, shelved.told)
}

section('§4 with look-alikes or no text of its own, a ref of the latest read acts as on 1.1.1 unless its own text and the text around it both read differently')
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
  show(formOf(labels, ['Ada']))
  const filled = refsOf((await call({ action: 'tree' })).result, /\[(\d+)\] AXTextField/g)
  show(formOf(labels, ['', 'Ada']))
  const emptied = await click(filled[0]!)
  check("a field is never followed by its value: its text cut and pasted into the next field leaves the first field's ref on the first field", emptied.outcome === 'succeeded' && emptied.landed === at(270, 62), `${emptied.told} — a field's own text is its title alone: src/tools/computer/screenMap.ts, nameOf`)
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const bravo = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  show(sceneOf(['Alpha', 'Bravo · typing…', 'Charlie']))
  const renamed = await click(bravo)
  check('a row whose own words change in place, nothing around it moved: its ref clicks it, as on 1.1.1', renamed.outcome === 'succeeded' && renamed.landed === at(85, 120), renamed.told)
  show(sceneOf(['Alpha', 'Bravo', 'Bravo', 'Delta']))
  const twin = (await find({ role: 'AXStaticText', text: 'Bravo' }, BRAVO))[0]!
  const own = await click(twin)
  check('two rows of the same text: with the list as read the first one clicks its own row', own.outcome === 'succeeded' && own.landed === at(85, 120), own.told)
  show(sceneOf(['Delta', 'Alpha', 'Bravo', 'Bravo']))
  const before = clicks().length
  const replaced = await click(twin)
  check('…and with the list reordered so that Alpha stands in its place: refused with its reason, nothing clicked', replaced.outcome === 'failed' && replaced.first.includes(`ref:${twin}: ${CHANGED}`) && clicks().length === before, `${replaced.told} — another element stands there: ${LAW}`)
  show(todoOf(['Buy milk', 'Call the bank', 'Book the dentist']))
  const remove = (await find({ role: 'AXButton', name: 'Delete' }, /\[(\d+)\] AXButton "Delete"/g))[1]!
  show(todoOf(['Buy milk', 'Call the bank today', 'Book the dentist']))
  const edited = await click(remove)
  check("text typed into a row's own field leaves the row's look-alike button on its ref, as on 1.1.1", edited.outcome === 'succeeded' && edited.landed === at(475, 112), edited.told)
}

section('§5 with look-alikes or no text of its own, a ref older than a later read acts only while every text of the window reads as it did')
{
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const open = (await find({ role: 'AXButton', name: 'Open' }, OPEN))[1]!
  await call({ action: 'tree' })
  const held = await click(open)
  check("nothing moved since: the Bravo row's Open is clicked by its old ref", held.outcome === 'succeeded' && held.landed === at(205, 127), `${held.told} — an old ref whose window reads as it did is the same element: ${LAW}`)
  show(todoOf(['Buy milk', 'Call the bank', 'Book the dentist']))
  const remove = (await find({ role: 'AXButton', name: 'Delete' }, /\[(\d+)\] AXButton "Delete"/g))[1]!
  await call({ action: 'tree' })
  show(todoOf(['Call the bank', 'Book the dentist', 'Buy milk']))
  const reordered = await click(remove)
  check("a to-do list of text fields reordered at the same length: the old ref of the second row's Delete is refused in 1.1.1's sentence, nothing clicked", reordered.outcome === 'failed' && reordered.first.includes(`ref:${remove}: ${GONE}`) && clicks().length === 0, `${reordered.told} — a field's value is counted: ${LAW}, textsOf`)
  show(mailOf(inbox))
  const star = (await find({ role: 'AXButton', name: 'Not starred' }, /\[(\d+)\] AXButton "Not starred"/g))[2]!
  await find({ role: 'AXButton', name: 'Invoice 1043' }, /\[(\d+)\] AXButton "Invoice 1043"/g)
  const kept = await click(star)
  check('three mails that read alike: with the list as read the star of the second is clicked by its old ref', kept.outcome === 'succeeded' && kept.landed === at(50, 140), kept.told)
  show(mailOf([...inbox.slice(1), ['Older', 'Receipt 8', 'Mon']]))
  const before = clicks().length
  const shifted = await click(star)
  check('the top mail archived and an older one loaded below, so the list keeps its length and moves up one row: the third alike mail stands where the second was, and the old ref is refused, nothing clicked', shifted.outcome === 'failed' && shifted.first.includes(`ref:${star}: ${GONE}`) && clicks().length === before, `${shifted.told} — rows that read alike are told apart only by the rest of the window: ${LAW}, textsOf`)
  show(todoOf(['Buy milk', 'Call the bank', 'Book the dentist']))
  const early = (await find({ role: 'AXButton', name: 'Delete' }, /\[(\d+)\] AXButton "Delete"/g))[1]!
  show(todoOf(['Buy milk', 'Call the bank today', 'Book the dentist']))
  const late = (await find({ role: 'AXButton', name: 'Delete' }, /\[(\d+)\] AXButton "Delete"/g))[1]!
  const priced = await click(early)
  const fresh = await click(late)
  check("its price: text typed into a field and a read since retire the older ref of that row's look-alike button; the later read's ref clicks it", priced.outcome === 'failed' && priced.first.includes(`ref:${early}: ${GONE}`) && fresh.outcome === 'succeeded' && fresh.landed === at(475, 112), `${priced.told} | ${fresh.told}`)
}

section('§6 on a cut walk no name is known to be the only one: nothing is followed')
{
  show(feedOf(['One', 'Two', 'Three'], [0, 0, 2100]))
  const listed = await call({ action: 'find', target: { role: 'AXStaticText', text: 'One says' } })
  const one = refsOf(listed.result, /\[(\d+)\] AXStaticText "One says"/g)[0]!
  check('the walk is cut inside the third block, and "One says" stands once in the part walked', Number.isInteger(one) && listed.result.includes('truncated:'), listed.result.slice(0, 300))
  const own = await click(one)
  check('with the blocks as read its ref clicks it', own.outcome === 'succeeded' && own.landed === at(160, 60), own.told)
  show(feedOf(['Two', 'One', 'Three'], [0, 0, 2100]))
  const swapped = await click(one)
  check('with the first two blocks swapped it is not followed to its new place: refused with its reason, nothing clicked', swapped.outcome === 'failed' && swapped.first.includes(`ref:${one}: ${CHANGED}`) && clicks().length === 0, `${swapped.told} — past the cut another "One says" may stand: ${LAW}`)
  show(feedOf(['One', 'Two', 'Three'], [0, 0, 2100]))
  const early = refsOf((await call({ action: 'find', target: { role: 'AXStaticText', text: 'One says' } })).result, /\[(\d+)\] AXStaticText "One says"/g)[0]!
  await call({ action: 'find', target: { role: 'AXButton', name: 'Reply' } })
  const still = await click(early)
  check('a read since and nothing moved: the old ref clicks it', still.outcome === 'succeeded' && still.landed === at(160, 60), still.told)
  show(feedOf(['Two', 'One', 'Three'], [0, 0, 2100]))
  const before = clicks().length
  const stale = await click(early)
  check("a read since and the blocks swapped: refused in 1.1.1's sentence, nothing clicked", stale.outcome === 'failed' && stale.first.includes(`ref:${early}: ${GONE}`) && clicks().length === before, stale.told)
  show(feedOf(['One', 'Two', 'Three'], [0, 0, 0]))
  const whole = refsOf((await call({ action: 'find', target: { role: 'AXStaticText', text: 'One says' } })).result, /\[(\d+)\] AXStaticText "One says"/g)[0]!
  show(feedOf(['Two', 'One', 'Three'], [0, 0, 2100]))
  const grown = await click(whole)
  check('read on a whole walk and acted on a cut one, the blocks swapped: not followed, refused, nothing clicked', grown.outcome === 'failed' && grown.first.includes(`ref:${whole}: ${CHANGED}`) && clicks().length === 0, `${grown.told} — the walk must be whole when the ref acts: ${LAW}`)
  show(feedOf(['One', 'Two', 'Three'], [0, 0, 2100]))
  const part = refsOf((await call({ action: 'find', target: { role: 'AXStaticText', text: 'One says' } })).result, /\[(\d+)\] AXStaticText "One says"/g)[0]!
  show(feedOf(['Two', 'One', 'Three'], [0, 0, 0]))
  const shrunk = await click(part)
  check('read on a cut walk and acted on a whole one, the blocks swapped: not followed, refused, nothing clicked', shrunk.outcome === 'failed' && shrunk.first.includes(`ref:${part}: ${CHANGED}`) && clicks().length === 0, `${shrunk.told} — the walk must be whole when the ref is read: src/tools/computer/screenMap.ts, treeRefRows`)
}

section('§7 refs belong to one window, and the newest 2,000 are kept')
{
  show(sceneOf(['Alpha', 'Bravo', 'Charlie']))
  const box = (await find({ role: 'AXTextArea', name: 'Message' }, BOX))[0]!
  show(sceneOf(['Alpha', 'Bravo', 'Charlie'], '', { ...chat, windowId: '8', title: 'Chat 2' }))
  const elsewhere = await click(box)
  check("another window's tree never resolves this window's ref", elsewhere.outcome === 'failed' && elsewhere.first.includes(`ref:${box}: ${GONE}`) && clicks().length === 0, elsewhere.told)
  show(sceneOf(Array.from({ length: 220 }, (_, nth) => `Chat ${nth}`)))
  const reads: number[] = []
  for (let nth = 0; nth < 7; nth++) reads.push(refsOf((await call({ action: 'tree', all: true })).result, /\[(\d+)\] AXStaticText "Chat 7"/g)[0]!)
  const forgotten = await click(reads[0]!)
  const remembered = await click(reads[3]!)
  check('seven reads of 400 rows each: a ref of the first is forgotten and refused, a ref of the fourth still clicks its row', reads[1]! - reads[0]! === 400 && forgotten.outcome === 'failed' && forgotten.first.includes(`ref:${reads[0]}: ${GONE}`) && remembered.outcome === 'succeeded' && remembered.landed === at(85, 480), `${forgotten.told} | ${remembered.told} | refs ${reads.join(' ')}`)
}

finish('prove-computer-refs-across-reads')
