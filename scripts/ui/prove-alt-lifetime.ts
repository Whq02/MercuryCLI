import { fixtureCli } from '../lib/builtProduct.ts';

let fail = 0;
const check = (label: string, cond: boolean, detail = ''): void => {
  console.log(`  ${cond ? '✓' : '✗'} ${label}${cond ? '' : ' — ' + detail}`);
  if (!cond) fail = 1;
};

type Part = { type?: string; tool_use_id?: string; content?: unknown };
const ran = await fixtureCli(
  [
    { kind: 'tool_use', id: 'toolu_alt_env', name: 'Bash', input: { command: 'printf "%s|%s" "${MERCURY_ALT_HELD-unset}" "${ALT_HELD_CONTROL-unset}"' } },
    { kind: 'text', text: 'The child said.' },
  ],
  ['run', '--sovereign', 'print the hold'],
  { env: { MERCURY_ALT_HELD: '1', ALT_HELD_CONTROL: 'inherited' } },
);
const result = ran.api
  .messageRequests()
  .flatMap(request => ((request.body as { messages?: Array<{ content?: unknown }> }).messages ?? []).flatMap(message => (Array.isArray(message.content) ? (message.content as Part[]) : [])))
  .find(part => part.type === 'tool_result' && part.tool_use_id === 'toolu_alt_env');
const said = typeof result?.content === 'string' ? result.content : Array.isArray(result?.content) ? result.content.map(part => String((part as { text?: unknown }).text ?? '')).join('') : '';
check(
  'a session launched inside a held alternate screen consumes the hold: a command it runs inherits the rest of its environment but not MERCURY_ALT_HELD',
  ran.status === 0 && said.split('\n')[0] === 'unset|inherited',
  `exit ${ran.status}, the command printed ${JSON.stringify(said)}; to fix, make adoptLauncherAltHold in src/screen/renderer/launcherAltHold.ts delete MERCURY_ALT_HELD when it takes the hold`,
);

process.exit(fail);
