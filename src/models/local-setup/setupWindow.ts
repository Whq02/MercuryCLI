import { kvGeometryOf } from '../local-server/localServerMemory.js'
import { parseOllamaTags, readLocalMachineTruth } from '../local-server/localServerTruth.js'
import { fitLocalWindowOn } from '../local-server/localWindowFit.js'
import { cappedLocalWindowFit, writeLocalWindowSetting } from '../roads/local/localWindow.js'
import { parallelSlotsSetting, num, readJson, rec, resolveSetupIo, str } from './setupIo.js'
import type { SetupIo, WindowChoice } from './setupTypes.js'

export async function chooseWindow(root: string, tag: string, seam: SetupIo = {}): Promise<WindowChoice> {
  const io = resolveSetupIo(seam)
  const [tags, show] = await Promise.all([readJson(io, `${root}/api/tags`), readJson(io, `${root}/api/show`, { model: tag })])
  const listed = parseOllamaTags(tags).find(m => m.name === tag)
  if (!listed) throw new Error(`${tag} is not listed by ${root}/api/tags`)
  if (listed.sizeBytes === undefined) throw new Error(`${root}/api/tags states no size for ${tag}`)
  const info = rec(rec(show)?.model_info)
  if (!info) throw new Error(`${root}/api/show gave no model_info for ${tag}`)
  const geometry = kvGeometryOf(info)
  if (!geometry) throw new Error(`the KV geometry of ${tag} could not be read from model_info`)
  const arch = str(info['general.architecture'])
  const trainedMax = (arch ? num(info[`${arch}.context_length`]) : undefined) ?? listed.trainedContext
  const truth = await readLocalMachineTruth({ env: io.env }, 'ollama')
  const fit = fitLocalWindowOn(truth, { name: tag, weightsBytes: listed.sizeBytes, geometry, ...(trainedMax !== undefined ? { trainedMax } : {}) }, parallelSlotsSetting())
  const choice: WindowChoice = { ...cappedLocalWindowFit(fit), tag }
  writeLocalWindowSetting({ id: tag, server: 'ollama', baseUrl: `${root}/v1` }, choice.window)
  return choice
}
