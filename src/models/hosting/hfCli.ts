export const HF_HUB_PIP_SPECS: readonly string[] = ["huggingface_hub==2.2.0; python_version >= '3.10'", "huggingface_hub==1.8.0; python_version < '3.10'"]

export function hfDownloadArgs(options: { model: string; revision?: string; include?: readonly string[]; localDir?: string }): string[] {
  return [options.model, ...(options.revision ? ['--revision', options.revision] : []), ...(options.include ?? []).flatMap(entry => ['--include', entry]), ...(options.localDir ? ['--local-dir', options.localDir] : [])]
}
