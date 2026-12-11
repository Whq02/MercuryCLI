#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod/v4'

serveStdio(async () => {
  const server = new McpServer({ name: 'app-fixture', version: '1.0.0' }, { capabilities: { tools: { listChanged: true } } })
  let connected = false
  server.registerTool(
    'connect',
    { description: 'Connect to the app; its document tools join the tool list.', inputSchema: z.object({}) },
    async () => {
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
  return server
})
