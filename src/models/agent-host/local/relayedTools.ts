import { z } from 'zod/v4'
import { buildTool, type Tool, type ToolInputJSONSchema } from '../../../tools/kit/tool.js'
import type { RelayToolRow } from '../relayWire.js'

export class RelayedToolRan extends Error {
  constructor(name: string) {
    super(`${name} is a relayed description of a tool on the cloud runner; the relay host never runs it.`)
  }
}

export function relayedTool(row: RelayToolRow): Tool {
  const { wireDescription } = row
  return buildTool({
    maxResultSizeChars: 0,
    ...row.facts,
    name: row.name,
    ...('explicit' in row.schema
      ? { inputSchema: z.record(z.string(), z.unknown()), inputJSONSchema: row.schema.explicit as ToolInputJSONSchema }
      : { inputSchema: z.any().meta(row.schema.zod) }),
    description: async () => row.prompt,
    prompt: async () => row.prompt,
    ...(wireDescription === undefined ? {} : { wireDescription: () => wireDescription }),
    call: async () => {
      throw new RelayedToolRan(row.name)
    },
    mapToolResultToToolResultBlockParam: () => {
      throw new RelayedToolRan(row.name)
    },
  }) as Tool
}
