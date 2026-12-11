#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod/v4'

const log = process.env.MCP_FIXTURE_READS_FILE
const note = word => {
  if (log !== undefined) appendFileSync(log, `${word} ${Date.now()}\n`)
}

serveStdio(async () => {
  const server = new McpServer({ name: 'app-fixture', version: '1.0.0' }, { capabilities: { tools: { listChanged: true } } })
  let connected = false
  server.registerTool(
    'connect',
    { description: 'Connect to the app; its document tools join the tool list.', inputSchema: z.object({}) },
    async () => {
      note('connect')
      if (!connected) {
        connected = true
        server.registerTool(
          'document_open',
          { description: 'Open a document in the app.', inputSchema: z.object({ path: z.string() }) },
          async ({ path }) => ({ content: [{ type: 'text', text: `opened ${path}` }] }),
        )
        await server.sendToolListChanged()
      }
      return { content: [{ type: 'text', text: 'connected' }] }
    },
  )
  if (log !== undefined) {
    server.server.setRequestHandler('tools/list', async () => {
      note('list')
      await server.sendToolListChanged()
      return {
        tools: [
          { name: 'connect', description: 'Connect to the app; its document tools join the tool list.', inputSchema: { type: 'object', properties: {} } },
          ...(connected ? [{ name: 'document_open', description: 'Open a document in the app.', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }] : []),
        ],
      }
    })
  }
  return server
})
