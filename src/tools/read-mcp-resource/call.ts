import { randomBytes } from 'node:crypto'
import type { ToolCall, ToolChecks, ToolUseContext } from '../kit/tool.js'
import { getBinaryBlobSavedMessage, persistBinaryContent } from '../../integrations/mcp/mcpOutputStorage.js'
import { mcpClientForTools } from '../../integrations/mcp/client/forTools.js'
import { mcpServerDenyDecision } from '../../permissions/rules/ruleReason.js'
import { READ_MCP_RESOURCE_TOOL_NAME } from './prompt.js'
import type { Input, Output } from './ReadMcpResourceTool.js'

type OutputEntry = Output['contents'][number]

type ResourceContent = {
  uri: string
  mimeType?: string
  text?: string
  blob?: string
}

function persistIdFor(index: number): string {
  return `mcp-resource-${Date.now()}-${index}-${randomBytes(4).toString('hex')}`
}

function isPersistError(
  result: Awaited<ReturnType<typeof persistBinaryContent>>,
): result is { error: string } {
  return Object.hasOwn(result, 'error')
}

async function projectEntry(
  entry: ResourceContent,
  index: number,
  server: string,
  requestedUri: string,
): Promise<OutputEntry> {
  const base: OutputEntry = { uri: entry.uri, mimeType: entry.mimeType }
  if (typeof entry.text === 'string') {
    return { ...base, text: entry.text }
  }
  if (typeof entry.blob !== 'string' || entry.blob.length === 0) {
    return base
  }
  const bytes = Buffer.from(entry.blob, 'base64')
  const persisted = await persistBinaryContent(bytes, entry.mimeType, persistIdFor(index))
  if (isPersistError(persisted)) {
    return { ...base, text: `Binary content could not be saved: ${persisted.error}` }
  }
  const savedText = getBinaryBlobSavedMessage(
    persisted.filepath,
    entry.mimeType,
    persisted.size,
    `MCP resource ${requestedUri} from server ${server}`,
  )
  return { ...base, blobSavedTo: persisted.filepath, text: savedText }
}

export const readMcpResourceCall: ToolCall<Input, Output> = async ({ server, uri }, context) => {
  const clients = context.options.mcpClients
  const client = clients.find(c => c.name === server)
  if (!client) {
    const names = clients.map(c => c.name).join(', ')
    throw new Error(`Server "${server}" not found. Available servers: ${names}`)
  }
  if (client.type !== 'connected') {
    throw new Error(`Server "${server}" is not connected`)
  }
  if (!client.capabilities?.resources) {
    throw new Error(`Server "${server}" does not support resources`)
  }
  const connected = await mcpClientForTools().ensureConnectedClient(client)
  const response: { contents?: readonly ResourceContent[] } = await connected.client.request({
    method: 'resources/read',
    params: { uri },
  })
  const rawContents = response.contents ?? []
  const contents = await Promise.all(
    rawContents.map((entry, index) => projectEntry(entry, index, server, uri)),
  )
  return { data: { contents } }
}

export const readMcpResourceChecks = {
  async checkPermissions(input: Input, context: ToolUseContext) {
    const denied = mcpServerDenyDecision(
      context.getAppState().toolPermissionContext,
      READ_MCP_RESOURCE_TOOL_NAME,
      input.server,
    )
    if (denied !== null) return denied
    return { behavior: 'allow' as const, updatedInput: input }
  },
} satisfies ToolChecks<Input>
