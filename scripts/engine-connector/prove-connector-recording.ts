#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { LISTENER_KINDS, type Recording } from './connectorScenarios.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const SCENARIOS = join(ROOT, 'scripts', 'engine-connector', 'connectorScenarios.ts')
const CONNECTOR = join(ROOT, 'src', 'engine', 'connector', 'daemonConnector.ts')
const SELF = 'scripts/engine-connector/prove-connector-recording.ts'

const RECORDED: Readonly<Record<string, { whole: string; events: string }>> = {
  'attach-and-detach': {
    whole: '483de764599009561bca869b5a2a80a8ecaed7f6571b3b2fc5ef4c3fb0e723a9',
    events: 'ad862a1d6ff2552ab7e16ed8229efe7717dc84e3d0c6a1552a7cf21564377df11fc4b8ed2a1d1fc4c847ccc5171466b817142fadc847ccc517142fadc717',
  },
  'send-delivered': {
    whole: 'f938a3ca4ea1cec520c002ef0b71a924bc36a7650765ae4cbba8a8edafcdccb5',
    events: '3c2280872f3ed71e17821759552a132f552a47454693deb2b3411c5f9a7c072231cedf8b47d84513f15bf4c4f3d24205f6aadca9b78eb201015ff4c907223502d71edbd647d8673347d8ae1b2638171466b872b0',
  },
  'send-queued-then-recalled': {
    whole: '8aef82d6a913b6409e48aeab1c785916185e5e92bd9b2c6797053f5e2589f42d',
    events: '074f80872f3e694d7e7247d81759552a4005552a8da64693deb2d9280ac69a7c0988762a47d85ff03fccbd34469301045ff0517cddf9552a56cf469303ce0ac69a7c32ed47d874d152a6c39e74d1ceacd73217dc74d113ec8e5474d1c006bd344693e1a9db18552a07dd4693bccb0ac69a7cb417aa346f04203bb417203bd293552a8aa9469307110ac69a7cf72d3eb988ef46932844e7fa517c171466b846cd',
  },
  'send-refused-held-failed': {
    whole: 'be54df1215e164f48b61a2c3c558cd451cb1eadbc073486ae3edea2e3885dea2',
    events: 'a00980872f3e600617821759552a289ad9054638d90504d2552a70f44693deb291b837c446939fd704d2552a70f44693e3651c5f9a7c484a552ae7df4693edba70f44693c2f7d6b4552af1ca469312a6469383af17dc3e40552af3b44693deb2f1ca4693b3838e54e6ea552a73364693deb20c2c46939a7c579b552a61334693deb2796446939a7c25f8552a925c4693deb2e95646939a7c5c4c552a2c0d4693deb2dd514693bdea560d552a05bb4693deb243612c0d46934aeb8d92deb297e3d0033e64a89f2ff9a89f52bbdeb2e3287518c013deb26fe886b817dc6d28deb2c29f8e54171466b85b6a',
  },
  'asks-answered-and-settled': {
    whole: '365e00b4a91fc8df1b5632ccc1f5c5c4a2d900dacac71112e0be84e1aed53dff',
    events: '52d680872f3e560a41dd08bf89d65dd547d81759b9ad08c315dab9ad042abfbb9a7bb6973ca9e2eba51dc169b6f5b697b13d64f7f3e3c1696597b697552a51124693deb2bd0b0ac6e06a6e3377a6bf39818477a68184c8fac8f7e5ed6fac5f198dd8c0bac169cdbece622e9617dc4100c16909188e549dd1a9b16006d5ed35c447d8cc59c169af4571d5a847e3d5a13a171466b872b0',
  },
  'interrupt-mid-turn': {
    whole: '7ef6d24892e9b7502c237f577e6e0e755c13dc06bd122272ff0518c749a0f8f0',
    events: '49e180872f3ecc59696d44d063fc796b9397c78547d81759d884d67bc3fdd154cc593ae98448d718469371d5db2ebaeb095acc593ae946d971d5b0b6cc593ae971d59c2ce4b8600627b647d8957d9c2c87948b0f1bace9b047d85195e81e07c63df6cc593ae98934d718469371d50861f49f751f55d9806417dccc593ae9d820d718469371d5f49f8e547b872582cc593ae9623371d55aae2c7ae6ff6006d99647d8171466b87399',
  },
  'rewind': {
    whole: '5d28ccb1825894044cd57e9366d8e883ba216bde980ae63879e1a883b6c5cf66',
    events: '113a80872f3e990301486354231f47d81759b2979aee8f71fb88dfac3499f7db01fd7b8c8a7d4932a09e1bcb47dd6bac7880405b2a87865ad5568c714f0dd55685ebec0bd556e3a77521d55660c15d4fd55613e20ca917dcd556fbe38e546006b39b47d8171466b87399',
  },
  'fold-and-its-exit': {
    whole: '69b6dc4dc35dcd515a94a37984311c93e8f41016044a473599c815e1176defdf',
    events: '05a480872f3e4372082b47d81759552aba4a1754dbfa84fd552adbb24693deb2021cd02646939a7c28e2051347d8f0afb9c928a64a7770527ed86c54aa5b46934693469346934693033f8781c38cb92da8aaab2b6d5cc38c7ed8b92df254469346934693469346938781ecb0ab2b5c5e06a8b92daa3547d8f25487818b2aba3e7a6747d8b3ab749bcd95d71e8781531047d8becf58c747668781e28eb92d171466b872b0',
  },
  'model-and-effort': {
    whole: 'c7140cb1c822410aa8f02c3280fd42ab1b585cccd2a27781c8b72ccb33b249a0',
    events: '4459dde5d93133df600617821759552abc6144834d1333dfdde5b622047d47d8b198b98dc7464483a04c4f340b1347d8dde5774f001413e1ac092fbb47d83fc31f57237b47d80831e121b05a4483ec160831e12156bb4483a1140831e12190f9448313e10831e12165484483b622047d47d80831e121a9cb44830b8717dc0831e1214483b0808e54e222437afac8ed88e2222ffd173f9dc647d87f7c7c57b8e4297550a047d8ed882975f24047d80c082975659347d8e3e02975315c47d82ffd2975638547d876b617dc297547d835658e5479279ffb17142fad7399',
  },
  'permission-mode': {
    whole: '2ea0e924741815e73baed2be18acd6efb77341f9929d97c733aaa9eca1f86a34',
    events: 'fe08b79864b598e6600617821759552ab798939cd824090bbcf347d8b79817593e24c9d725a77746de8b939c47d8b523bfb6d6f583c0939c47d876e117dcbfb6d6f5939c47d85ac08e547996d6f547d8792717142fad7399',
  },
  'carrier-gone-and-back': {
    whole: 'aed435f50f265ef132b7714dbd1ad8d8db445226cb0281b611c9cf11184eeb50',
    events: 'f86680872f3e6df490b208bfd29b4af347d81759db574497606f44977aed4497e448449710bc51b43161d89c4497673347d8f4a386e447d8768944974ca74497059744978d7551b428e99e0d2133171466b87399',
  },
  'transcript-unreadable': {
    whole: '5bc17a47ca4f896f6147ba861b44b9125e024af26ee08bf89f15bdf3f3556028',
    events: '515f80872f3e191006568a8b656647d81759552a60066f8d47d848b72aa7c6d6184f5c021724171466b87399',
  },
  'turn-completes-while-a-send-waits': {
    whole: 'c8b8d54f1f903652282f917e0fa0f876042095e039727f8703961bbbf1aac17a',
    events: 'd3ef80872f3eaa7bcf8b796b1caa95cb47d81759b5ff552a72cf4693deb240560ac69a7c16a947d828a69d3c845fd315513d47d8e52dcaaa28a6d7321de2428b47d8832a196d28a69d3cd71e624647d8d485552ab91c4693b6fc7f0f9a7c51c6983f4fec47d8d71eff0a47d828a6d71e300347d8d71e47d8d71e47d8171466b882ad',
  },
  'work-checkpoints-and-verbs': {
    whole: '88f2c1865243d565b9d513620afe37971331ece6f774b041c0f08f9bf74be854',
    events: '0aa8d6c9524147d81759552a497f891fad1247d89a8f6006b39b47d801acedc5e15ab1d69a2e87e357290367aba1086332c1fa6f59e52d01fa6fc84ede5ffa6ff1616fccfa6f5aa2e386ec97d2f0a9aaec976e8950c7ec9709aed19ab785160c47d81a2dffef315c5a3affef91ad449d9c15f8bacb1eb43ede0899b7d8494eb80db9b4caa779ab6e3a298eafa2526dfa7142129ff720aae51d61f7205884a7bcf7205c6d684ac156376447d8d27c8311022647d8e82b83110457a6e883116c1d8cf826a6377df48856bc40aa3e2cd584a9e765ac5333602bfd9b5333a396fd9b5333027f81f25333221aa851533316548c7317dc03d7cc4cfa6f1c6aec97fa09b78540d27c342aa7f7207e70e7ae164026a6f62f533300708e54213317142fad7399',
  },
  'admission': {
    whole: 'c0826d46cd68ca05e3da7868575f6b4797b423a6c4487f45aa1709eb88eb80a5',
    events: 'f723f7db3d0a5442f7db3d0ae1898f2ef7dbe89f3d0adaff552a66864693d57837c44693c1ebcee8e89f3d0a4c7bdfb07133552acf734693deb227b2a64e9a7c6006cfff47d81759dfb0c068d6d5447a7f3d18ecef002c6c907a4693ef00dfb0b3de0c824693ef00fc2973a1cde34693ef009d75cfa64693ef00dfb055f9a12e17142fad7399',
  },
  'notices-and-a-runner-restart': {
    whole: 'ee965b9c5407afbbd42876f9cf8d6c84ae1a752380110e25f224043b0b6b2b78',
    events: '524f80872f3e44d02a7b796b06e10bb0538847d81759298f4b4e47d828a6ee98ea51278747d828a66805399cdc9b9924141547d844f444b847d88b56552a3d664693deb24e460ac69a7c73cd552a85ad4693f40619709a7c98fd47d8d90270e2cfae9fc99f03c1b2bce828a6ee987bf8f649469315ce0bc08a1147d828a64e951510904a47d8171466b882ad',
  },
  'leave': {
    whole: 'b2e177173842158ecbd3f249bd0ec3f37ce7b3d2c8d2f11bdfd89f1b7079320d',
    events: '47997fce52dcf0b67fce3bfaef3b7fce40dada447fcea482de287fce3d6ffd587fce7f3567577fcedf04758c7fceaee729467fceaf333f597fce1490789fd5c5ebcdd5c53bfaef3bd7ee17142fad7399',
  },
  'tail-and-text-rows': {
    whole: '366aebd72100ae370e539ef5c1be0e8b5481729da45091f4181cd17ab9eb2c5c',
    events: 'faf080872f3e44d0fc44796b94667f0a47d817596c086cef0a5a01c1b4be87e83d26a3c89c13731ce92bacfc203493edbc11523e189f405afab2664328a613ea32c9557bfd19dc81da62024947d89a8f712c3cd3e9c95a2d8db0590e6ff8b575eed412476191472c91c3d2fda51281177ed85460d88a242fdcfa414dfe7bcc09da9861916c0c6b1c027695e4985134ea583cd486c787646856afda98ece0cd07d71e3409180147d8e28e033be3b6aee6796b171432577399',
  },
  'display-rows': {
    whole: 'c2ba73003a193a347e9269daa6133e33eafeb0a2c38aa150e63d3825ecbf16d4',
    events: 'd0f12dcbfa758f7180872f3e039bf3f3302193fa8f712c6f47d68f71910545628f713201b0a663de99148f71171466b87399',
  },
  'tool-progress': {
    whole: '280658699f867ce8cb72649987dc2880f9c0d6a43d3aacd4b45e5433232708bb',
    events: '53962a1d4c7c47d8552afe5c995f520909c047454b385b9fe13d1fc4b2e51714229efe7717dc84e3d0c6a1552a7cf215643766b817142fadff2d',
  },
  'busy-turn-with-no-facts': {
    whole: '72f675eadf84a3ed14d5cfe0fa25f15b1d6f3082ce28c4ddc4ab70b6d4bb7a33',
    events: 'f334a0e2198447d81759552a31ea13f0033f1325990e5efa385247d818cc1a4d62dab83eee7847d818cc4b27ec06a937495647d817dc18ccf4a68e54d2660c4d47d86006a78147d818cc17142fad7399',
  },
  'feeds-while-attached': {
    whole: 'f9947b72396ed6a5e4fc2276fcaa1d526c3ebc5e915a6e64fdd07c55efe3bf32',
    events: 'e39c2a1d495c068621d5c3ab1759552a7689a5e547d8a419254439d72713fc09109b63ede2b3939c993787fe229efe7717dc84e3d0c6a1552a7cf2156437f5db171442244a1617142fadff2d',
  },
  'a-watchdog-the-facts-spell-as-text': {
    whole: 'e287311bbc68a1d6437d355b133277442eb5c7bbba6ed8b67c996db94a3ad3d2',
    events: '90b1db0ad05b47d81759552abee524bb9d644b7e67d2ecc76fc917321c2267d28c8a6fc91732086e60063942ff32eeb247d817142fad7399',
  },
  'the-setting-chosen-again-while-another-model-serves': {
    whole: '9413aeb3104f710560765b9277d36e002e6757ac2dce713bc6330f992528e691',
    events: 'ee4ff734ab491759552adde544833d0f9403b622d939e0a147d8dde553f73d0f9403b622f73471db47d817142fad7399',
  },
  'quiet-carrier-mid-send': {
    whole: '0685544cc7e8da6ec8f6c0c7e57d2e65d6eddb28b18fc8bfb6a92d9550436406',
    events: 'cd5780872f3ed71e17821759552ac7b8552aa3914693deb233cc6902c4c347d87a2db654413bda24cc593ae937059c85469371d5084f6b30adacdd15814cca9201ec46937ac5656fd71eeced47d841f0552af4d24693a609e62dd81247d8b4be2011d71e2fa747d8748d648e4693b4b0f29d92dd552a4693deb2d6c8b75b9a7cd71e397247d8171466b80e07',
  },
  'two-answers-to-one-ask': {
    whole: '239052996adc56789c76ad2ed6b88534c809277a93c75eefba75b50cc331701c',
    events: '4d9580872f3e1dae033d08bfe728556c47d817598b3d0f545fc08d17552a34814693deb20ac6ad5fdf6bf5b4fd65c1694dc50b3a15da0f54ec298d171912ca53c169818419ede2eba13a6006da675cdb47d8171466b872b0',
  },
  'transcript-shrinks-mid-turn': {
    whole: '3150ffb3782065602e9821c885df762aa63162b9cd6e6e0688e004bca7df913f',
    events: '56f480872f3e11692afc2020265e47d81759885194378f71c7aebe233104de427b2b5cac0d699180552a79774693deb242b10ac69a7c257136ac47d89ab742fe71723fb23d4544c71b8b8f71a22de0611b0c02e32c73528e36ac56f9d2e9d71e63a7cbca47d8171466b872b0',
  },
  'daemon-dies-and-restarts': {
    whole: '2c1a6b058ef62446ace640271d6e48979e1ba83299cc74b7a8aaac81fbc71985',
    events: 'a7e080872f3e44d028e2796b62471b9547d81759a251a5ad552af7d54693deb26a4d0ac69a7ce61247d87689a61896511fddfded449749814497a9854497b3534497f6c951b4139ad47a108f79f74497c61347d82b474a1646937a3f47d89a8f3a6f6a7347d84497a6da35aaa6d569c970ca0e1ebc70a34fdcf959b45e7747d8171466b872b0',
  },
  'listeners-that-call-back': {
    whole: '8e5f1f17ec2c78cfa448fc3f170b798f488949f0fa207ab6eda04860ea94a3f3',
    events: 'c02d80872f3ed387f56308bf1c24bbf147d8175946b7459a5bf37f14157dc1696b6e857c4693e07630b215dab41e63203a539342fb2f65d501818c87c4198b2aef86b5b17ed847d8c169bbab857c4693e076919e8d00ab2bdbfaed2238c7d71e39872e2547d8171466b87399',
  },
  'send-demoted-then-delivered': {
    whole: '8dc6c2e29b42fa49b2a911c4468d26815b451a75e872d900a595780acb1dd5e5',
    events: 'acb180872f3ed71e17821759552aca24552a37544693deb2c3a41c5f9a7c07229356dfdd4fec47d8673347d807225adbe0b1a20d47d80e3d552aaf4b0cb72e1f6285d525b1e66d4de21f5b540722d15dd71e5c5a47d8171466b872b0',
  },
  'an-echo-retired': {
    whole: '014a4cebc9a9063cf7bae1784c2b49500d981f81096510547f88c9e7ab77e915',
    events: '2c8b80872f3e44d03a65796bde3c21ef47d8175953d2552a122e4693deb2e1800ac69a7cf611552ab72e4693d5ed19709a7ca9de47d87e1a9bb647d80640b42447d810c2d60295483f17ac2547d8171466b882ad',
  },
  'transcript-grows-while-it-is-read': {
    whole: '4b5b13e482dc01f70d41f845393da7d89e984efa70c9c57de38dccb1772aabc8',
    events: '76e980872f3e44d0740a796b47bc6b3247d817599cbb76393d6278b9600633a647d8171466b87399',
  },
  'watcher-fires-twice': {
    whole: '8395deb22dc4602449d12cda78db4300da0b9cabb4da9fc131bf32d71de0e197',
    events: 'fc5380872f3e36b8cc12796b8a55b27947d817592fed9aedeae9d54de2acbfdf7fc52ba47c44aa3c6006f27647d8171466b87399',
  },
  'the-two-turn-starts-differ': {
    whole: '1a2e25384ff732558b4acafb6a42507eed1b60d5b22b3e0524f64ba8a306f1a8',
    events: '23c480872f3e44d0f4f1796bdfb0482f7c4847d817598b0947d88a4247d888df30586006decf47d8171466b87399',
  },
}

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
const sha = (text: string): string => createHash('sha256').update(text).digest('hex')
const mark = (event: string): string => sha(event).slice(0, 4)
const digestOf = (events: readonly string[]): { whole: string; events: string } => ({ whole: sha(events.join('\n')), events: events.map(mark).join('') })

const scratch = mkdtempSync(join(tmpdir(), 'connector-recording-proof-'))
function record(name: string): Recording {
  const out = join(scratch, `${name}.json`)
  const run = spawnSync(process.execPath, [SCENARIOS, '--emit', out], { cwd: ROOT, encoding: 'utf8', env: process.env, timeout: 240_000 })
  if (run.status !== 0) {
    console.log(run.stdout)
    console.log(run.stderr)
    throw new Error(`the scenarios did not run to their end (exit ${run.status}): the lines above name the step`)
  }
  return JSON.parse(readFileSync(out, 'utf8')) as Recording
}
function publicMethods(): string[] {
  const options = ts.parseJsonConfigFileContent(ts.readConfigFile(join(ROOT, 'tsconfig.json'), ts.sys.readFile).config, ts.sys, ROOT).options
  const program = ts.createProgram([CONNECTOR], { ...options, noEmit: true })
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(CONNECTOR)
  const symbol = source === undefined ? undefined : checker.getExportsOfModule(checker.getSymbolAtLocation(source)!).find(s => s.name === 'DaemonSessionConnector')
  if (symbol === undefined) return []
  return checker
    .getPropertiesOfType(checker.getDeclaredTypeOfSymbol(symbol))
    .filter(member => {
      const declaration = member.valueDeclaration
      return declaration !== undefined && ts.isMethodDeclaration(declaration) && (ts.getCombinedModifierFlags(declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) === 0
    })
    .map(member => member.name)
    .sort()
}
function firstDifference(name: string, events: readonly string[], recorded: string): string {
  let at = 0
  while (at < events.length && mark(events[at]!) === recorded.slice(at * 4, at * 4 + 4)) at++
  let context = 'the opening of the scenario'
  for (let i = Math.min(at, events.length - 1); i >= 0; i--) {
    const event = JSON.parse(events[i]!) as { step?: string; call?: string }
    if (event.step !== undefined || event.call !== undefined) {
      context = event.step !== undefined ? `the step "${event.step.slice(0, 120)}"` : `the call of ${event.call}`
      break
    }
  }
  const was = recorded.length / 4
  if (at >= events.length) return `${name}: ${events.length} events where ${was} were recorded; the recording ends early, after ${context}`
  return `${name}: event ${at + 1} of ${events.length} (${was} recorded), in ${context}, is not the recorded one: ${events[at]!.slice(0, 600)}`
}

const first = record('first')
const names = Object.keys(first.scenarios)

if (process.argv.includes('--write')) {
  const dir = resolve(process.argv[process.argv.indexOf('--write') + 1]!)
  mkdirSync(dir, { recursive: true })
  for (const name of names) writeFileSync(join(dir, `${name}.jsonl`), first.scenarios[name]!.join('\n') + '\n')
  writeFileSync(join(dir, 'digests.json'), `${JSON.stringify(Object.fromEntries(names.map(name => [name, digestOf(first.scenarios[name]!)])), null, 1)}\n`)
  writeFileSync(join(dir, 'coverage.json'), `${JSON.stringify({ called: first.called, woken: first.woken }, null, 1)}\n`)
  console.log(`wrote ${names.length} recordings, digests.json and coverage.json to ${dir}`)
  rmSync(scratch, { recursive: true, force: true })
  process.exit(0)
}
if (process.argv.includes('--digests')) {
  console.log(`const RECORDED: Readonly<Record<string, { whole: string; events: string }>> = ${JSON.stringify(Object.fromEntries(names.map(name => [name, digestOf(first.scenarios[name]!)])), null, 2)}`)
  rmSync(scratch, { recursive: true, force: true })
  process.exit(0)
}

section('§1 the scenarios drive the connector the same way twice: every call, every wake and every answer in the same order')
{
  const second = record('second')
  const moved = names.filter(name => first.scenarios[name]!.join('\n') !== (second.scenarios[name] ?? []).join('\n'))
  check(`${names.length} scenarios recorded twice give ${names.length} equal recordings`, moved.length === 0 && Object.keys(second.scenarios).length === names.length, moved.map(name => firstDifference(name, second.scenarios[name] ?? [], digestOf(first.scenarios[name]!).events)).join(' · '))
}

section('§2 what the scenarios reach: every public method of the class and every kind of listener')
{
  const methods = publicMethods()
  const uncalled = methods.filter(name => !first.called.includes(name))
  check(`the class has public methods to call (${methods.length} read from the program's symbols)`, methods.length > 0)
  check(`every public method of DaemonSessionConnector is called by a scenario (${methods.length - uncalled.length} of ${methods.length})`, uncalled.length === 0, `add a call of ${uncalled.join(', ')} to a scenario in scripts/engine-connector/connectorScenarios.ts`)
  const asleep = LISTENER_KINDS.filter(kind => !first.woken.includes(kind))
  check(`every kind of listener is woken by a scenario (${LISTENER_KINDS.length - asleep.length} of ${LISTENER_KINDS.length})`, asleep.length === 0, `no scenario wakes ${asleep.join(', ')}`)
  const events = names.reduce((sum, name) => sum + first.scenarios[name]!.length, 0)
  console.log(`  ${names.length} scenarios · ${events} events`)
}

section('§3 the connector behaves as recorded, scenario by scenario')
if (process.platform === 'win32') {
  console.log('  the recordings are kept for hosts with POSIX paths; on this host §1 and §2 stand alone')
} else {
  const unrecorded = names.filter(name => RECORDED[name] === undefined)
  const gone = Object.keys(RECORDED).filter(name => !names.includes(name))
  check(`every scenario has a recording and every recording a scenario (${names.length} scenarios, ${Object.keys(RECORDED).length} recordings)`, unrecorded.length === 0 && gone.length === 0, `no recording: ${unrecorded.join(', ') || 'none'} · no scenario: ${gone.join(', ') || 'none'} — bun ${SELF} --digests prints the table RECORDED holds`)
  for (const name of names) {
    const recorded = RECORDED[name]
    if (recorded === undefined) continue
    const now = digestOf(first.scenarios[name]!)
    check(
      `${name}: ${first.scenarios[name]!.length} events, as recorded`,
      now.whole === recorded.whole,
      `${firstDifference(name, first.scenarios[name]!, recorded.events)} — to read the whole of it, write the recordings of the tree before the change and of this one (bun ${SELF} --write <folder>) and compare ${name}.jsonl; when the change of behaviour is meant, RECORDED in ${SELF} takes the table --digests prints`,
    )
  }
}

rmSync(scratch, { recursive: true, force: true })
console.log(failures === 0 ? '\nprove-connector-recording: the connector behaves as recorded' : `\nprove-connector-recording: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
