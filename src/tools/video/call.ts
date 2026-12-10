import { writeFileSync } from 'node:fs'
import { writeUnderLease } from '../../crew/leases/door.js'
import type { ToolCall } from '../kit/tool.js'
import { getCwd } from '../../platform/files/cwd.js'
import { modelReceivesImageBlocks } from '../../models/facts/capabilities.js'
import { readImageWithTokenBudget } from '../read/call/image.js'
import { generateVideo, projectVideoPath } from '../../integrations/media-video/generate.js'
import type { VideoInput } from '../../integrations/video-shapes/types.js'
import type { Output } from './VideoTool.js'

export const videoCall: ToolCall<VideoInput, Output> = async (input, context) => {
  const startedAt = Date.now()
  const project = getCwd()
  const data: Output = await generateVideo(input, project, context.abortController.signal)
  if (data.framePath && modelReceivesImageBlocks(context.options.engineModel)) {
    try {
      const image = await readImageWithTokenBudget(data.framePath)
      data.inlinePath = `${data.framePath}.inline`
      data.inlineMediaType = image.file.type
      await projectVideoPath(project, data.inlinePath)
      const inlinePath = data.inlinePath
      writeUnderLease([inlinePath], () => writeFileSync(inlinePath, Buffer.from(image.file.base64, 'base64'), { flag: 'wx', mode: 0o600 }))
    } catch {
      delete data.inlinePath
      delete data.inlineMediaType
      data.result += '\nPreview could not be prepared for the model; open the saved frame.'
    }
  }
  return { data, effect: {
    operation: 'video.generate', outcome: data.outcome,
    changedPaths: [data.path, data.framePath, data.inlinePath].filter((path): path is string => !!path),
    evidence: data.result, startedAt, completedAt: Date.now(),
    details: { jobId: data.jobId, duration: data.duration, usage: data.usage },
  } }
}
