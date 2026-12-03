#!/usr/bin/env bun
import { reporter } from './fixtures/world.ts'

const { check, section, done } = reporter('change the check in src/tools/copyedit/check.ts')
const { copyeditChecks, copyeditKeepNames, copyeditPutBack } = await import('../../src/tools/copyedit/check.ts')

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

done('prove-copyedit-check')
