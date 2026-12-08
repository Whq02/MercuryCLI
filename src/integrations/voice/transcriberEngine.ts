import type { whisper } from '../../platform/native/bindings.js'
import type { NativeAddon } from '../../platform/native/loader.js'

export interface PhraseStream {
  feed(pcm: Buffer): void
  finish(): Promise<whisper.TranscriptAnswer>
  cancel(): void
}

export interface EngineModel {
  readonly info: whisper.ModelInfo
  transcribe(pcm: Buffer, options: whisper.TranscribeOptions): Promise<whisper.TranscriptAnswer>
  openStream(options: whisper.StreamOptions): Promise<PhraseStream>
  unload(): void
}

export async function loadEngineModel(addon: NativeAddon<'whisper'>, path: string, useGpu: boolean): Promise<EngineModel> {
  const model = await addon.loadModel(path, useGpu)
  return {
    info: addon.modelInfo(model),
    transcribe: (pcm, options) => addon.transcribe(model, pcm, options),
    openStream: async options => {
      const stream = await addon.openStream(model, options)
      return {
        feed: pcm => addon.feedStream(stream, pcm),
        finish: () => addon.finishStream(stream),
        cancel: () => addon.cancelStream(stream),
      }
    },
    unload: () => addon.unloadModel(model),
  }
}
