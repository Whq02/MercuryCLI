import { readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { getOriginalCwd } from '../../../boot/process-state/processState.js'
import { leaseRefusalFor, leaseRefusalForNewFilesIn, type LeaseRefusal } from '../../../crew/leases/door.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { getCwd } from '../../../platform/files/cwd.js'
import { mediaConfigModule, mediaRoot, readMediaSettings } from '../../media/settings.js'

type MediaWrites = { named: string[]; folder?: string; configured?: boolean; project: string }

async function configuredOutputs(): Promise<string | undefined> {
  try {
    const settings = readMediaSettings()
    const config = await (await mediaConfigModule({ ...settings, host: undefined })).readMediaConfig(mediaRoot(settings))
    return config.outputs
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

async function exportSavesMasks(pipeline: unknown, project: string): Promise<boolean> {
  let document = pipeline
  if (typeof pipeline === 'string') {
    try {
      document = JSON.parse(await readFile(resolve(project, pipeline), 'utf8')) as unknown
    } catch (error) {
      passedOver(error)
      return false
    }
  }
  const steps = (document as { steps?: unknown } | null | undefined)?.steps
  if (!Array.isArray(steps)) return false
  return steps.some((step: { kind?: unknown; inputs?: { mask?: unknown; workflow?: unknown } } | null) => step?.kind === 'workflow-import' || step?.inputs?.mask !== undefined || step?.inputs?.workflow !== undefined)
}

async function mediaWrites(tool: string, input: Record<string, unknown>): Promise<MediaWrites> {
  const given = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : undefined
  const project = tool.startsWith('pipeline_') ? resolve(getCwd(), given ?? '.') : given ?? getOriginalCwd()
  if (!isAbsolute(project)) return { named: [], project }
  const named = (value: unknown): string[] => (typeof value === 'string' && value !== '' ? [resolve(project, value)] : [])
  const own = join(project, 'media')
  if (tool === 'image_generate' || tool === 'video_generate') {
    if (tool === 'image_generate' && input.dry === true) return { named: named(input.export_workflow), project }
    const outputs = await configuredOutputs()
    return { named: tool === 'image_generate' ? named(input.export_workflow) : [], folder: outputs ?? own, configured: outputs !== undefined, project }
  }
  if (tool === 'pipeline_run') return input.dry === true ? { named: [], project } : { named: [], folder: own, project }
  if (tool === 'pipeline_import_workflow') return { named: named(input.destination), project }
  if (tool === 'pipeline_export_workflow') return (await exportSavesMasks(input.pipeline, project)) ? { named: named(input.destination), folder: own, project } : { named: named(input.destination), project }
  return { named: [], project }
}

export async function mediaLeaseRefusal(tool: string, input: Record<string, unknown>): Promise<LeaseRefusal | null> {
  const writes = await mediaWrites(tool, input)
  const named = leaseRefusalFor(getCwd(), writes.named)
  if (named !== null || writes.folder === undefined) return named
  const saved = leaseRefusalForNewFilesIn(getCwd(), [writes.folder])
  if (saved === null) return null
  const where = writes.configured === true ? `${tool} saves into ${writes.folder}, the outputs folder of the media configuration.` : `${tool} saves into the media folder of its cwd argument, here ${writes.project}.`
  return { ...saved, message: `${saved.message} ${where}` }
}
