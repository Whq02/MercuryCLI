import type { Command as CommanderCommand } from 'commander'
import { binaryName } from '../../platform/product/product.js'

export type McpAddOptions = {
  scope?: string
  transport?: string
  env?: string[]
  header?: string[]
  clientId?: string
  clientSecret?: boolean
  callbackPort?: string
}

function collectList(value: string, previous: string[]): string[] {
  return [...previous, value]
}

export function registerMcpAddCommand(mcp: CommanderCommand): void {
  const cmd = binaryName()
  mcp
    .command('add')
    .description('Add an MCP server')
    .argument('[name]', 'server name')
    .argument('[commandOrUrl]', 'the command to launch it, or its URL')
    .argument('[args...]', 'stdio subprocess arguments')
    .option('-s, --scope <scope>', 'configuration scope (local, user, or project)', 'local')
    .option('-t, --transport <transport>', 'transport type (stdio, sse, http)')
    .option('-e, --env <env...>', 'environment variables for a stdio server (KEY=VALUE)', collectList, [])
    .option('-H, --header <header...>', 'HTTP headers for an SSE/HTTP server', collectList, [])
    .option('--client-id <clientId>', 'OAuth client id')
    .option('--client-secret', 'read the OAuth client secret (prompt, or MERCURY_MCP_CLIENT_SECRET)')
    .option('--callback-port <port>', 'fixed OAuth callback port')
    .addHelpText(
      'after',
      `\nExamples:\n  ${cmd} mcp add docs https://docs.example.com/mcp --transport http\n  ${cmd} mcp add gateway https://gw.example.com/mcp --transport http --header "Authorization: Bearer TOKEN"\n  ${cmd} mcp add tools -e API_KEY=secret -- npx run-tools\n  ${cmd} mcp add runner -- my-server --flag value\n`,
    )
    .action(async (name: string | undefined, commandOrUrl: string | undefined, args: string[] | undefined, options: McpAddOptions) => {
      const { addMcpServer } = await import('./addAction.js')
      await addMcpServer(cmd, name, commandOrUrl, args, options)
    })
}
