import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StandIn } from '../../lib/signInStandIn.ts'

const data = mkdtempSync(join(tmpdir(), 'walker-devin-cli-'))
mkdirSync(join(data, 'devin'))
writeFileSync(join(data, 'devin', 'credentials.toml'), '# written by the walker\nwindsurf_api_key = "walker-devin-cli-key-0001-zz"\napi_server_url = "https://server.codeium.com"\n\n[account]\nemail = "walker@example.com"\n')
process.on('exit', () => rmSync(data, { recursive: true, force: true }))

export const standIn: StandIn = {
  id: 'devin-cli',
  env: { XDG_DATA_HOME: data },
  answer: () => undefined,
}
