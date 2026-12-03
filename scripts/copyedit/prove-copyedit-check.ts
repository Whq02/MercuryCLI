#!/usr/bin/env bun
import { reporter } from './fixtures/world.ts'

const { check, section, done } = reporter('change the check in src/tools/copyedit/check.ts')
const { copyeditChecks, copyeditFaults, copyeditKeepNames, copyeditPutBack } = await import('../../src/tools/copyedit/check.ts')

const listed = (draft: string, result: string): string => copyeditChecks(draft, result).join('; ')

section('a name that opens a sentence and is gone from the result is listed, whatever verb follows')
for (const verb of ['deletes', 'reads', 'supports', 'uses', 'handles']) {
  const found = listed(`Mercury ${verb} nothing.`, `Merge ${verb} nothing.`)
  check(`"Mercury ${verb} nothing." rewritten as "Merge ${verb} nothing." lists Mercury`, /\bMercury\b/.test(found), found)
}
check('a name ending in s before "is" is listed too', /\bPostgres\b/.test(listed('Postgres is supported.', 'Postgre is supported.')), listed('Postgres is supported.', 'Postgre is supported.'))
check('a name seen again inside a sentence is still listed as a name', listed('Mercury is fast. We built Mercury for that.', 'Merge is fast. We built it for that.') === 'the name Mercury', listed('Mercury is fast. We built Mercury for that.', 'Merge is fast. We built it for that.'))

section('a word with an inner dot or slash counts as a link')
check('mercury.dev changed to mercury.com is listed', /the link mercury\.dev/.test(listed('Read the guide at mercury.dev today.', 'Read the guide at mercury.com today.')), listed('Read the guide at mercury.dev today.', 'Read the guide at mercury.com today.'))
check('docs.example.com/start with its path changed is listed', /the link docs\.example\.com\/start/.test(listed('Start at docs.example.com/start now.', 'Start at docs.example.com/begin now.')), listed('Start at docs.example.com/start now.', 'Start at docs.example.com/begin now.'))
check('a link that is kept is not listed, at the end of a sentence either', listed('The guide is at mercury.dev.', 'You can find the guide at mercury.dev.') === '', listed('The guide is at mercury.dev.', 'You can find the guide at mercury.dev.'))
check('an abbreviation, a decimal and a version are no links', !/the link/.test(listed('It is 3.5 GB, e.g. for v1.1.3 of the app.', 'About three gigabytes, for the app.')), listed('It is 3.5 GB, e.g. for v1.1.3 of the app.', 'About three gigabytes, for the app.'))

section('numbers are compared by count')
check('"5 dollars for 5 users" rewritten as "9 dollars for 5 users" lists the number 5', /the number 5\b/.test(listed('It is 5 dollars for 5 users.', 'It is 9 dollars for 5 users.')), listed('It is 5 dollars for 5 users.', 'It is 9 dollars for 5 users.'))
check('both kept, in another order, lists nothing', listed('It is 5 dollars for 5 users.', 'For 5 users it costs 5 dollars.') === '', listed('It is 5 dollars for 5 users.', 'For 5 users it costs 5 dollars.'))

section('the noise stays small: what is still there is not listed')
check('an ordinary first word that comes back in lower case is not listed', listed('Coding agents can edit your repo.', 'Your repo can be edited by coding agents.') === '', listed('Coding agents can edit your repo.', 'Your repo can be edited by coding agents.'))
check('a first word that is a function word is never listed', listed('The guide is here. This is it.', 'Here is a guide for you.') === '', listed('The guide is here. This is it.', 'Here is a guide for you.'))
check('a first word that is gone is listed as an opening word, not as a name', listed('Build faster with us.', 'Go faster with us.') === 'the opening word Build', listed('Build faster with us.', 'Go faster with us.'))

section('names, links and code are held back from the engine and put back after')
const DENSE = 'Search with Brave or Tavily keys through `mercury run`, read [the guide](docs/ENGINES.md) and https://example.test/docs/start, or crates.io and GitHub.'
const kept = copyeditKeepNames(DENSE)
check('the text the engine gets holds none of them', !/Brave|Tavily|mercury run|ENGINES|example\.test|crates\.io|GitHub/.test(kept.text) && /\{1\}/.test(kept.text), kept.text)
check('the words around them stay as written', kept.text.startsWith('Search with ') && kept.text.includes(' keys through '), kept.text)
check('put back, the text is the draft again', copyeditPutBack(kept.text, kept.kept) === DENSE, copyeditPutBack(kept.text, kept.kept))
check('a name the engine moved comes back where the engine put it', copyeditPutBack('Use {2} or {1}.', ['Brave', 'Tavily']) === 'Use Tavily or Brave.')
const lost = copyeditPutBack(kept.text.replace(/\{1\}/, 'it'), kept.kept)
check('a placeholder the engine dropped leaves its name out, and the check line lists it', copyeditChecks(DENSE, lost).length >= 1, JSON.stringify(copyeditChecks(DENSE, lost)))
const braced = 'Fill in {1} with your name.'
check('a draft that already holds a {number} is sent as written', copyeditKeepNames(braced).text === braced && copyeditKeepNames(braced).kept.length === 0, JSON.stringify(copyeditKeepNames(braced)))
check('an opening word is not held back', !copyeditKeepNames('Build faster with us.').kept.includes('Build'), JSON.stringify(copyeditKeepNames('Build faster with us.')))

section('each try is judged on every check, and each fault is named')
const TRY_DRAFT = 'Mercury searches with Brave or Tavily keys, runs `mercury run` and /llmhost, and keeps 118 MB of embeddings on macOS. It ships 187 suites.'
const TRY_GOOD = 'Mercury searches with Brave or Tavily keys. It runs `mercury run` and /llmhost and keeps 118 MB of embeddings on macOS, with 187 suites.'
const faults = (answer: string, more: { examples?: string[]; capped?: boolean } = {}, draft = TRY_DRAFT): string[] => copyeditFaults(draft, answer, more)
check('a rewrite that keeps everything passes', faults(TRY_GOOD).length === 0, JSON.stringify(faults(TRY_GOOD)))
check('a name gone is a missing name', JSON.stringify(faults(TRY_GOOD.replace('Tavily', 'other'))) === '["missing"]', JSON.stringify(faults(TRY_GOOD.replace('Tavily', 'other'))))
check('a number gone is missing', JSON.stringify(faults(TRY_GOOD.replace('187', 'many'))) === '["missing"]', JSON.stringify(faults(TRY_GOOD.replace('187', 'many'))))
check('code that lost its backticks is missing', JSON.stringify(faults(TRY_GOOD.replace('`mercury run`', 'mercury run'))) === '["missing"]', JSON.stringify(faults(TRY_GOOD.replace('`mercury run`', 'mercury run'))))
check('a command that lost its slash is missing', JSON.stringify(faults(TRY_GOOD.replace('/llmhost', 'llmhost'))) === '["missing"]', JSON.stringify(faults(TRY_GOOD.replace('/llmhost', 'llmhost'))))
check('a name in lower case only is a lowered name', JSON.stringify(faults(TRY_GOOD.replace('Brave', 'brave'))) === '["lowered"]', JSON.stringify(faults(TRY_GOOD.replace('Brave', 'brave'))))
check('a sentence that starts with a small letter fails', faults(TRY_GOOD.replace('It runs', 'it runs')).includes('small start'), JSON.stringify(faults(TRY_GOOD.replace('It runs', 'it runs'))))
check('a sentence may start with a command, a file name or code', faults('Mercury searches with Brave or Tavily keys. /llmhost and `mercury run` work, and docs/README.md keeps 118 MB of embeddings on macOS, with 187 suites.').length === 0, JSON.stringify(faults('Mercury searches with Brave or Tavily keys. /llmhost and `mercury run` work, and docs/README.md keeps 118 MB of embeddings on macOS, with 187 suites.')))
check('a dash between words where the draft has none fails, a hyphenated word does not', faults(TRY_GOOD.replace('keys. It', 'keys — it')).includes('dash') && !faults(TRY_GOOD.replace('searches', 'well-searched')).includes('dash'), JSON.stringify(faults(TRY_GOOD.replace('keys. It', 'keys — it'))))
check('a dash is allowed where the draft has one', !faults('Mercury runs — fast.', {}, 'Mercury runs — quickly.').includes('dash'), JSON.stringify(faults('Mercury runs — fast.', {}, 'Mercury runs — quickly.')))
check('under 0.6 or over 1.4 times the draft\'s words fails, and so does an answer cut at its limit', faults('Mercury searches with Brave, Tavily, `mercury run`, /llmhost, 118 MB, macOS, 187.').includes('length') && faults(`${TRY_GOOD} ${TRY_GOOD}`).includes('length') && faults(TRY_GOOD, { capped: true }).includes('length'), JSON.stringify([faults('Mercury searches with Brave, Tavily, `mercury run`, /llmhost, 118 MB, macOS, 187.'), faults(TRY_GOOD, { capped: true })]))
check('a praise word the draft does not use fails', JSON.stringify(faults(TRY_GOOD.replace('keys.', 'keys, a powerful pair.'))) === '["praise"]', JSON.stringify(faults(TRY_GOOD.replace('keys.', 'keys, a powerful pair.'))))
check('"we", "us" or "our" where the draft has none fails', JSON.stringify(faults(TRY_GOOD.replace('It runs', 'We run'))) === '["we"]' && !faults('Our tool runs.', {}, 'Our tool works.').includes('we'), JSON.stringify(faults(TRY_GOOD.replace('It runs', 'We run'))))
check('five words in a row from the voice examples fail, unless the draft has them too', JSON.stringify(faults(TRY_GOOD.replace('with 187 suites', 'and keeps your repo rules as law, with 187 suites'), { examples: ['Keeps your repo rules as law and finds past decisions.'] })) === '["voice"]' && faults(TRY_GOOD, { examples: ['It ships 187 suites in all.'] }).length === 0, JSON.stringify(faults(TRY_GOOD.replace('with 187 suites', 'and keeps your repo rules as law, with 187 suites'), { examples: ['Keeps your repo rules as law and finds past decisions.'] })))
check('an answer in another alphabet fails', faults('Mercury ищет с Brave или Tavily, запускает `mercury run` и /llmhost, хранит 118 MB на macOS, 187 наборов.').includes('script'), JSON.stringify(faults('Mercury ищет с Brave или Tavily, запускает `mercury run` и /llmhost, хранит 118 MB на macOS, 187 наборов.')))
check('an empty answer fails on its length', faults('').includes('length'), JSON.stringify(faults('')))

section('a name is capitalised words with nothing but spaces between them, so a draft checked against itself lists nothing')
for (const draft of ['Open /mcp for MCPs & Skills in the boot menu.', 'Keyless `WebSearch` and markdown `WebFetch` search for you.', 'Bridges for [Unity](docs/UNITY.md), [Blender](docs/BLENDER.md) and [Godot](docs/GODOT.md) ship too.']) {
  check(`nothing is missing from "${draft}" against itself, and the one fault is that it is unchanged`, copyeditChecks(draft, draft).length === 0 && JSON.stringify(copyeditFaults(draft, draft)) === '["unchanged"]', JSON.stringify([copyeditChecks(draft, draft), copyeditFaults(draft, draft)]))
}
check('a name of several words still reads as one: Apache License, Session Manager', JSON.stringify(copyeditChecks('It is under the Apache License and opens the Session Manager.', 'It is under a licence and opens a manager.')) === JSON.stringify(['the name Apache License', 'the name Session Manager']), JSON.stringify(copyeditChecks('It is under the Apache License and opens the Session Manager.', 'It is under a licence and opens a manager.')))

section('an answer that is not a rewrite of the draft fails: the draft unchanged, or too little of it')
const PLAIN = 'Set up local image and video models on your own computer in a few minutes, and keep them running between sessions.'
const REWORDED = 'Get local image and video models running on your own computer in minutes, and they stay up between sessions.'
check('a rewrite of a draft with no name, number or link passes', faults(REWORDED, {}, PLAIN).length === 0, JSON.stringify(faults(REWORDED, {}, PLAIN)))
check('the draft handed back unchanged fails', JSON.stringify(faults(PLAIN, {}, PLAIN)) === '["unchanged"]', JSON.stringify(faults(PLAIN, {}, PLAIN)))
check('the draft with only its punctuation and spacing changed reads as unchanged', JSON.stringify(faults(PLAIN.replace(',', ' —').replace('.', '!'), {}, PLAIN).filter(fault => fault !== 'dash')) === '["unchanged"]', JSON.stringify(faults(PLAIN.replace(',', ' —').replace('.', '!'), {}, PLAIN)))
const INSTRUCTION_BACK = 'Rewrite the text below so it reads like a person wrote it, not a language model, and vary the length of each sentence.'
check('the instruction written back fails as too little of the draft', faults(INSTRUCTION_BACK, {}, PLAIN).includes('unrelated'), JSON.stringify(faults(INSTRUCTION_BACK, {}, PLAIN)))
const ELSEWHERE = 'The trademark policy covers the use of the product name and its marks, and the licences of bundled code are listed apart.'
check('text about something else fails as too little of the draft', faults(ELSEWHERE, {}, PLAIN).includes('unrelated'), JSON.stringify(faults(ELSEWHERE, {}, PLAIN)))

section('a placeholder the draft\'s map does not hold, one twice, or one lost fails the try; a swapped order does not')
{
  const SWAP = 'Pick Brave or Tavily for search.'
  const held = copyeditKeepNames(SWAP)
  const judge = (raw: string): string[] => copyeditFaults(SWAP, copyeditPutBack(raw, held.kept), { placeholders: { sent: held.text, answer: raw } })
  const both = held.text
  check('the held draft holds two placeholders', /\{1\}/.test(both) && /\{2\}/.test(both), both)
  check('an invented placeholder fails', judge(`${both} Or {3}.`).includes('placeholder'), JSON.stringify(judge(`${both} Or {3}.`)))
  check('a placeholder written twice fails', judge(both.replace('{2}', '{1}')).includes('placeholder'), JSON.stringify(judge(both.replace('{2}', '{1}'))))
  check('a lost placeholder fails', judge(both.replace(' or {2}', '')).includes('placeholder'), JSON.stringify(judge(both.replace(' or {2}', ''))))
  check('the two in swapped order are no fault of their own', !judge(both.replace('{1}', '{X}').replace('{2}', '{1}').replace('{X}', '{2}')).includes('placeholder'), JSON.stringify(judge(both.replace('{1}', '{X}').replace('{2}', '{1}').replace('{X}', '{2}'))))
}

done('prove-copyedit-check')
