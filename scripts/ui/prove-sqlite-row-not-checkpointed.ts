import { Database } from 'bun:sqlite'
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedHome } from '../tools/readViewKit.js'

isolatedHome(import.meta.filename)
const { runArtifactArena, grabScreens, sendStamp } = await import('../streaming/artifactArena.js')
let passed = 0, failed = 0
const rowNoteWhere = 'where to look: the write card is src/permissions/cards/file-dialog/FilePermissionDialog.tsx, the delete card src/tools/write/SqliteDeletePermissionRequest.tsx, the note text and the answers sqliteRowRewindNote in src/tools/write/structuredTargets.ts used by src/tools/write/WriteTool.ts, the screen result src/tools/write/rows.tsx. Detail follows.\n'
const check = (name: string, ok: boolean, detail = '') => { ok ? passed++ : failed++; console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${ok ? '' : ` ${rowNoteWhere}${detail}`}`) }
const NOTE = 'Not checkpointed: a rewind will not restore this row.'
const run = await runArtifactArena({
  cols: 120, rows: 40, seconds: 40, keep: true, endText: 'The row requests are complete.',
  ...(process.env.MERCURY_PROOF_DIST ? { distPath: process.env.MERCURY_PROOF_DIST } : {}),
  turns: cwd => [
    { kind: 'tool_use', name: 'Read', input: { file_path: join(cwd, 'notes.txt') } },
    { kind: 'tool_use', name: 'Write', input: { file_path: join(cwd, 'notes.txt'), content: 'second text\n' } },
    { kind: 'tool_use', name: 'Read', input: { file_path: `${join(cwd, 'data.sqlite')}:items/1` } },
    { kind: 'tool_use', name: 'Write', input: { file_path: `${join(cwd, 'data.sqlite')}:items/1`, content: '{"value":"changed"}' } },
    { kind: 'tool_use', name: 'Read', input: { file_path: `${join(cwd, 'data.sqlite')}:items/2` } },
    { kind: 'tool_use', name: 'Write', input: { file_path: `${join(cwd, 'data.sqlite')}:items/2#delete`, content: 'DELETE' } },
    { kind: 'text', text: 'The row requests are complete.' },
  ],
  seedHome: (_config, cwd) => {
    writeFileSync(join(cwd, 'notes.txt'), 'first text\n')
    const db = new Database(join(cwd, 'data.sqlite'))
    db.run("CREATE TABLE items(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO items VALUES(1,'first value'),(2,'second value'),(3,'third value')")
    db.close()
  },
  sends: ['after:Type a prompt:200:hello', 'after:hello:400:\\r', 'after:overwrite:1600:\\r', 'after:Write this row?:1600:\\r', 'after:Delete this row?:1600:\\r'],
  anchor: { needle: 'Delete this row?', atMs: 14000 },
})
try {
  const frameAt = (needle: string, offset: number): string => {
    const send = run.sendLog.find(entry => entry.after === needle)
    return send ? grabScreens(run, 120, 40, [sendStamp(run, send) + offset])[0]!.rows.join('\n') : ''
  }
  const writeCard = frameAt('Write this row?', -500), deleteCard = frameAt('Delete this row?', -500), after = frameAt('Delete this row?', 5000)
  console.log(`ROW WRITE CARD\n${writeCard}\nDELETE CARD\n${deleteCard}\nAFTER\n${after}`)
  check('the row write card says before approval that a rewind will not restore the row', writeCard.includes(NOTE), writeCard)
  check('the deletion card says the same above its question', deleteCard.includes(NOTE) && deleteCard.indexOf(NOTE) < deleteCard.indexOf('Delete this row?'), deleteCard)
  check('the plain file card says nothing of it', !frameAt('overwrite', -500).includes('checkpointed') && frameAt('overwrite', -500).includes('notes.txt'))
  check('the screen result of the row write and of the deletion each say not checkpointed', (after.match(/· not checkpointed/g) ?? []).length === 2 && after.includes('Deleted one SQLite row'), after)
  const history = join(run.paths.home, '.mercury', 'file-history')
  const kept = existsSync(history) ? (readdirSync(history, { recursive: true }) as string[]).map(name => join(history, name)).filter(file => statSync(file).isFile()) : []
  const size = statSync(join(run.paths.cwd, 'data.sqlite')).size
  check('the plain file is checkpointed as before', kept.length === 1 && statSync(kept[0]!).size === 'first text\n'.length, kept.map(file => `${file} ${statSync(file).size}`).join(' '))
  check('no copy of the database is in the file history', !kept.some(file => statSync(file).size === size), kept.map(file => `${file} ${statSync(file).size}`).join(' '))
  const answers = (run.fixture.messageRequests() as { body: { messages: { content: unknown }[] } }[]).at(-1)!.body.messages.flatMap(message => Array.isArray(message.content) ? message.content : []).filter((part: { type?: string }) => part.type === 'tool_result').map((part: { content?: unknown }) => typeof part.content === 'string' ? part.content : JSON.stringify(part.content))
  const updated = answers.find(answer => answer.includes('has been updated successfully') && answer.includes('items/1')) ?? '', deleted = answers.find(answer => answer.includes('Deleted one SQLite row')) ?? '', plain = answers.find(answer => answer.includes('notes.txt') && answer.includes('updated successfully')) ?? ''
  check('the row write answer says it and repeats the row as it was', updated.includes(`${NOTE} The row was:\\n{\\n  "id": 1,\\n  "value": "first value"\\n}`) || updated.includes(`${NOTE} The row was:\n{\n  "id": 1,\n  "value": "first value"\n}`), updated)
  check('the deletion answer says it and repeats the row as it was', deleted.includes(`the row is absent on read-back. ${NOTE} The row was:`) && deleted.includes('"value": "second value"'), deleted)
  check('the plain file answer is unchanged', plain !== '' && !plain.includes('checkpointed') && !plain.includes('The row was'), plain)
  const db = new Database(join(run.paths.cwd, 'data.sqlite'), { readonly: true })
  const rows = JSON.stringify(db.query('SELECT * FROM items ORDER BY id').all())
  db.close()
  check('both row changes were applied', rows === '[{"id":1,"value":"changed"},{"id":3,"value":"third value"}]', rows)
} finally { run.cleanup() }
const REACH = 'Other rows may change with it: foreign keys in child and notes; trigger audit_delete.'
const MISSING = 'Row not found; nothing will be deleted.'
const cards = await runArtifactArena({
  cols: 120, rows: 40, seconds: 70, keep: true, endText: 'The card requests are complete.',
  ...(process.env.MERCURY_PROOF_DIST ? { distPath: process.env.MERCURY_PROOF_DIST } : {}),
  turns: cwd => [
    { kind: 'tool_use', name: 'Read', input: { file_path: `${join(cwd, 'data.sqlite')}:items/1` } },
    { kind: 'tool_use', name: 'Write', input: { file_path: `${join(cwd, 'data.sqlite')}:items/1`, content: '{"value":"changed"}' } },
    { kind: 'tool_use', name: 'Write', input: { file_path: `${join(cwd, 'data.sqlite')}:items/9`, content: '{"value":"ninth"}' } },
    { kind: 'tool_use', name: 'Read', input: { file_path: `${join(cwd, 'data.sqlite')}:gone/1` } },
    { kind: 'tool_use', name: 'Write', input: { file_path: `${join(cwd, 'data.sqlite')}:gone/1#delete`, content: 'DELETE' } },
    { kind: 'tool_use', name: 'Read', input: { file_path: `${join(cwd, 'data.sqlite')}:parent/1` } },
    { kind: 'tool_use', name: 'Write', input: { file_path: `${join(cwd, 'data.sqlite')}:parent/1#delete`, content: 'DELETE' } },
    { kind: 'tool_use', name: 'Write', input: { file_path: `${join(cwd, 'data.sqlite')}:gone/9#delete`, content: 'DELETE' } },
    { kind: 'text', text: 'The card requests are complete.' },
  ],
  seedHome: (_config, cwd) => {
    const db = new Database(join(cwd, 'data.sqlite'))
    db.run(`PRAGMA foreign_keys=ON;
CREATE TABLE items(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO items VALUES(1,'first value'),(2,'second value');
CREATE TABLE gone(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO gone VALUES(1,'visible before deletion'),(2,'stays');
CREATE TABLE parent(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO parent VALUES(1,'the one shown');
CREATE TABLE child(id INTEGER PRIMARY KEY, parent INTEGER REFERENCES parent(id) ON DELETE CASCADE); INSERT INTO child VALUES(10,1),(11,1);
CREATE TABLE notes(id INTEGER PRIMARY KEY, parent INTEGER REFERENCES parent(id) ON DELETE SET NULL); INSERT INTO notes VALUES(20,1);
CREATE TABLE audit(line TEXT);
CREATE TRIGGER audit_delete AFTER DELETE ON parent BEGIN INSERT INTO audit VALUES('deleted'); END;`)
    db.close()
  },
  sends: ['after:Type a prompt:200:hello', 'after:hello:400:\\r', 'after:items/1:2600:\\r', 'after:items/9:2600:\\r', 'after:Delete this row?:1600:\\r', `after:${REACH.split(':')[0]}:1600:\\r`, `after:${MISSING}:1600:\\r`],
  anchor: { needle: 'items/9', atMs: 12000 },
})
try {
  const frameAt = (needle: string, offset: number): string => {
    const send = cards.sendLog.find(entry => entry.after === needle)
    return send ? grabScreens(cards, 120, 40, [sendStamp(cards, send) + offset])[0]!.rows.join('\n') : ''
  }
  const writeCard = (frame: string): string => frame.slice(frame.lastIndexOf('Write SQLite row'))
  const update = writeCard(frameAt('items/1', -300)), insert = writeCard(frameAt('items/9', -300))
  const gone = frameAt('Delete this row?', -500), reach = frameAt(REACH.split(':')[0]!, -500), missing = frameAt(MISSING, -500), settled = frameAt(MISSING, 3000)
  console.log(`UPDATE CARD\n${update}\nNEW ROW CARD\n${insert}\nDELETE CARD\n${gone}\nREACH CARD\n${reach}\nMISSING CARD\n${missing}\nSETTLED\n${settled}`)
  for (const [name, frame, address, json] of [['the update of an existing row', update, 'data.sqlite:items/1', '{"value":"changed"}'], ['a new row', insert, 'data.sqlite:items/9', '{"value":"ninth"}']] as const) {
    check(`${name}: the card is titled Write SQLite row and asks Write this row?`, frame.includes('Write SQLite row') && frame.includes('Write this row?'), `${frame}\nthe row-write card in src/permissions/cards/file-write/FileWritePermissionRequest.tsx`)
    check(`${name}: the card does not call the row a file`, !frame.includes('Create file') && !frame.includes('Overwrite file') && !/Do you want to (?:create|overwrite)/.test(frame), `${frame}\nremove the file wording from the row-write card in src/permissions/cards/file-write/FileWritePermissionRequest.tsx`)
    const at = { address: frame.indexOf(address), json: frame.indexOf(json), note: frame.indexOf(NOTE), question: frame.indexOf('Write this row?') }
    check(`${name}: the address, the JSON and the rewind line stand above the question`, at.address >= 0 && at.json > at.address && at.note > at.json && at.question > at.note, `${JSON.stringify(at)}; reorder the row-write card in src/permissions/cards/file-write/FileWritePermissionRequest.tsx to address, JSON, rewind line, question`)
    check(`${name}: the three choices stand`, frame.includes('1. Yes') && frame.includes('2. Yes, allow all edits for this session') && frame.includes('3. No, and tell Mercury what to do differently'), `${frame}\nrestore the three choices of the row-write card in src/permissions/cards/file-write/FileWritePermissionRequest.tsx`)
  }
  check('the delete card names the deletion and shows the row before approval', gone.includes('Delete SQLite row') && gone.includes('Delete this row?') && gone.includes('visible before deletion') && !gone.includes('Create file') && !gone.includes('Overwrite file'), `${gone}\nsee src/tools/write/SqliteDeletePermissionRequest.tsx`)
  check('a row nothing hangs from has no reach line on its card', !gone.includes('Other rows'), `${gone}\nsqliteDeletionReach in src/tools/write/structuredTargets.ts must answer empty for a table with no foreign keys or triggers`)
  check('the reach card says what else may change, under the row and above the question', reach.includes(REACH) && reach.indexOf('the one shown') >= 0 && reach.indexOf('the one shown') < reach.indexOf(REACH) && reach.indexOf(REACH) < reach.indexOf('Delete this row?'), `${reach}\nsqliteDeletionReach in src/tools/write/structuredTargets.ts, layout in src/tools/write/SqliteDeletePermissionRequest.tsx`)
  check('a missing row shows the not-found line before approval', missing.includes('Delete SQLite row') && missing.includes(MISSING), `${missing}\nsee src/tools/write/SqliteDeletePermissionRequest.tsx`)
  const flat = settled.replace(/\s+/g, ' ')
  check('the reach delete counts the other rows that changed, the plain delete counts none', flat.includes('4 other rows changed with it') && /Deleted one SQLite row — data\.sqlite:gone\/1 · not checkpointed/.test(flat), `${settled}\nthe sqlite delete branch in src/tools/write/structuredTargets.ts and the result line in src/tools/write/rows.tsx`)
  const db = new Database(join(cards.paths.cwd, 'data.sqlite'), { readonly: true })
  const items = JSON.stringify(db.query('SELECT * FROM items ORDER BY id').all())
  const left = JSON.stringify(db.query('SELECT * FROM gone ORDER BY id').all())
  const cascade = JSON.stringify({ child: db.query('SELECT count(*) AS n FROM child').get(), notes: db.query('SELECT parent FROM notes').all(), audit: db.query('SELECT line FROM audit').all() })
  db.close()
  check('both rows were written after their approvals', items === '[{"id":1,"value":"changed"},{"id":2,"value":"second value"},{"id":9,"value":"ninth"}]', `${items}; an approved Write to data.sqlite:items/N did not reach the table`)
  check('each delete applied only its addressed outcome: row 1 gone, row 2 kept, the missing row deleted nothing', left === '[{"id":2,"value":"stays"}]', `${left}; the sqlite delete branch in src/tools/write/structuredTargets.ts`)
  check('the reach delete took the cascade, the set-null and the trigger with it', cascade === '{"child":{"n":0},"notes":[{"parent":null}],"audit":[{"line":"deleted"}]}', cascade)
} finally { cards.cleanup() }
console.log(`${passed}/${passed + failed} checks`)
process.exitCode = failed ? 1 : 0
