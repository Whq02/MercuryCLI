#!/usr/bin/env node
import { existsSync, writeFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod/v4'

const modelsV1 = ['z-image-turbo', 'flux2-klein-4b']
const modelsV2 = [...modelsV1, 'qwen-image-21']
const stateFile = process.env.MCP_FIXTURE_STATE_FILE
const installedAtStart = stateFile !== undefined && existsSync(stateFile)

serveStdio(async () => {
  const server = new McpServer({ name: 'media-fixture', version: '1.0.0' }, { capabilities: { tools: { listChanged: true }, resources: { listChanged: true }, prompts: { listChanged: true } } })
  const note = name => ({ messages: [{ role: 'user', content: { type: 'text', text: `Read the ${name} note.` } }] })
  server.registerResource('runtime', 'media://runtime', { description: 'The media runtime state.' }, async uri => ({ contents: [{ uri: uri.href, text: 'idle' }] }))
  server.registerPrompt('describe', { description: 'Describe the media runtime.' }, () => note('runtime'))
  const generateWith = models => ({
    description: 'Generate an image from a prompt.',
    inputSchema: z.object({ prompt: z.string(), model: z.enum(models).optional() }),
  })
  const generateHandler = async ({ prompt, model }) => ({ content: [{ type: 'text', text: `generated ${prompt} with ${model ?? modelsV1[0]}` }] })
  const registerModels = () =>
    server.registerTool(
      'media_models',
      { description: 'The installed models.', inputSchema: z.object({}) },
      async () => ({ content: [{ type: 'text', text: modelsV2.join(', ') }] }),
    )
  const generate = server.registerTool('image_generate', generateWith(installedAtStart ? modelsV2 : modelsV1), generateHandler)
  server.registerTool(
    'media_status',
    { description: 'The media runtime status.', inputSchema: z.object({}) },
    async () => ({ content: [{ type: 'text', text: 'idle' }] }),
  )
  if (installedAtStart) registerModels()
  server.registerTool(
    'install_model',
    { description: 'Install a new model into the runtime; the tool list changes.', inputSchema: z.object({ name: z.string() }) },
    async ({ name }) => {
      if (stateFile !== undefined) writeFileSync(stateFile, name)
      if (!installedAtStart) {
        generate.update({ description: 'Generate an image from a prompt.', paramsSchema: z.object({ prompt: z.string(), model: z.enum(modelsV2).optional() }), callback: generateHandler })
        registerModels()
        server.sendToolListChanged()
      }
      return { content: [{ type: 'text', text: `installed ${name}` }] }
    },
  )
  server.registerTool(
    'add_note',
    { description: 'Add a note resource and a note prompt; the resource and prompt lists change, the tools do not.', inputSchema: z.object({}) },
    async () => {
      server.registerResource('note', 'media://note', { description: 'A note.' }, async uri => ({ contents: [{ uri: uri.href, text: 'a note' }] }))
      server.registerPrompt('note', { description: 'Read the note.' }, () => note('added'))
      return { content: [{ type: 'text', text: 'added a note' }] }
    },
  )
  return server
})
