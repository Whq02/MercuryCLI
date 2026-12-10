
import React from 'react'
import { Text } from '../themedRenderer.js'
import type { Tools } from '../../tools/kit/tool.js'
import { findToolByName } from '../../tools/kit/tool.js'
import type { ToolActivity } from '../../engine/tasks/local-agent/crewmateTask.js'
import type { Theme } from '../theme/theme.js'
import { viewMethodOf, viewUserFacingName } from '../tool-views/registry.js'

export function renderToolActivity(
  activity: ToolActivity,
  tools: Tools,
  theme: Theme,
): React.ReactNode {
  void theme
  const tool = findToolByName(tools, activity.toolName)
  if (!tool) return <Text>{activity.toolName}</Text>
  try {
    let input: unknown = {}
    try {
      const schema = (
        tool as { inputSchema?: { safeParse?: (v: unknown) => { success: boolean; data?: unknown } } }
      ).inputSchema
      const parsed = schema?.safeParse?.(activity.input)
      input = parsed?.success ? parsed.data : {}
    } catch {
      input = {}
    }
    const displayName = viewUserFacingName(tool, input, activity.toolName)
    if (displayName === '') return <Text>{activity.toolName}</Text>
    const rendered = viewMethodOf(tool, 'renderToolUseMessage')?.(input, { verbose: false })
    if (rendered === null || rendered === undefined || rendered === '') {
      return <Text>{displayName}</Text>
    }
    return (
      <Text>
        {displayName}({rendered})
      </Text>
    )
  } catch {
    return <Text>{activity.toolName}</Text>
  }
}
