import { writeFileSync } from 'node:fs'
import { writeUnderLease } from '../../crew/leases/door.js'
import type { ToolCall, ToolChecks } from '../kit/tool.js'
import { getCwd } from '../../platform/files/cwd.js'
import { modelReceivesImageBlocks } from '../../models/facts/capabilities.js'
import { readImageWithTokenBudget } from '../read/call/image.js'
import { generateVideo, projectVideoPath, prepareVideo } from '../../integrations/media-video/generate.js'
import type { VideoInput } from '../../integrations/video-shapes/types.js'
import type { Output } from './VideoTool.js'
import { join } from 'node:path'
import { leaseDenialForWrite } from '../../permissions/rules/filesystem.js'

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

export const videoChecks = {
  async checkPermissions(input: VideoInput) {
    try {
      const plan = await prepareVideo(input, getCwd())
      const leased = leaseDenialForWrite([join(plan.outputDir, 'video.mp4')])
      if (leased !== null) return leased
      return {
        behavior: 'ask' as const,
        message: `Generate a billable video with ${plan.selection.name} (${plan.selection.model}) at ${plan.selection.baseUrl}?\nPrompt: ${input.prompt}\nSend references: ${plan.references.map(reference => `${reference.path} (${reference.role})`).join(', ') || 'none'}\nOutput: ${plan.job.duration}s, ${plan.job.resolution}, ${plan.job.ratio} → ${plan.outputDir}${input.callback_url ? `\nSend task callbacks to: ${input.callback_url}` : ''}`,
        updatedInput: { ...input, provider: plan.selection.name },
      }
    } catch (error) {
      return { behavior: 'deny' as const, message: (error as Error).message, decisionReason: { type: 'other' as const, reason: (error as Error).message } }
    }
  },
  async validateInput(input: VideoInput) {
    try { await prepareVideo(input, getCwd()); return { result: true as const } }
    catch (error) { return { result: false as const, message: (error as Error).message } }
  },
} satisfies ToolChecks<VideoInput>
