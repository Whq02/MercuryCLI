const DEVIN_MODEL_PREFIX = 'devin/'

export function isDevinModelId(model: string): boolean {
  return model.trim().toLowerCase().startsWith(DEVIN_MODEL_PREFIX)
}

export function devinWireId(model: string): string {
  const trimmed = model.trim().replace(/\[(?:[0-9]+m|served)\]/gi, '')
  return isDevinModelId(trimmed) ? trimmed.slice(DEVIN_MODEL_PREFIX.length) : trimmed
}

export function devinQualifiedId(id: string): string {
  return `${DEVIN_MODEL_PREFIX}${devinWireId(id)}`
}
