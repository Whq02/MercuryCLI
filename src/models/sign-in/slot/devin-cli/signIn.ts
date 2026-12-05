import { homedir } from 'node:os'
import type { SignIn } from '../signIn.js'
import { DEVIN_API_HOSTS, credentialPaths, topLevelStrings } from './credentials.js'

export const signIn: SignIn = {
  id: 'devin-cli',
  label: 'Devin CLI',
  how: 'the login in its credentials.toml',
  hosts: () => [],
  plainEnv: ['APPDATA', 'XDG_DATA_HOME'],
  borrows: { whose: 'the Devin CLI', paths: ({ env, home }) => credentialPaths(env, home) },
  sources: [
    { url: 'https://docs.devin.ai/cli/enterprise/devin-auth.md', read: '2026-12-04' },
    { url: 'https://docs.devin.ai/cli/enterprise/windsurf-auth.md', read: '2026-12-04' },
    { url: 'https://docs.devin.ai/cli/reference/commands', read: '2026-12-04' },
  ],
  start: async (_ui, io) => {
    const paths = credentialPaths(io.env, homedir())
    for (const file of paths) {
      let text: string | undefined
      try {
        text = io.readFile(file)
      } catch (error) {
        throw new Error(`Mercury cannot read the Devin CLI's login at ${file} (${error instanceof Error ? error.message : String(error)}).`)
      }
      if (text === undefined) continue
      const found = topLevelStrings(text)
      if (found === undefined) throw new Error(`The Devin CLI's login at ${file} is not TOML that Mercury can read.`)
      const key = found.windsurf_api_key?.trim()
      if (!key) throw new Error(`The Devin CLI's login at ${file} has no windsurf_api_key in it: run \`devin auth login\`, then choose this again.`)
      const server = found.api_server_url
      if (server) {
        const host = URL.canParse(server) ? new URL(server).host : undefined
        if (host === undefined || !DEVIN_API_HOSTS.includes(host)) throw new Error(`The Devin CLI's login at ${file} is for the API server ${server}; Mercury takes it only for ${DEVIN_API_HOSTS.join(' or ')}.`)
      }
      return { accessToken: key }
    }
    throw new Error(`Mercury found no Devin CLI login in ${paths.join(', ')}: run \`devin auth login\`, then choose this again.`)
  },
  into: {
    family: 'devin',
    keep: async login => {
      const { writeStoredDevinApiKey } = await import('../../account-ledger/providerSecrets.js')
      writeStoredDevinApiKey(login.accessToken)
    },
  },
}
