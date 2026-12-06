export const ADVISORY_KINDS = ['hosted-drives']

export const PARTIAL_SCOPES = ['suites']

export const answersWholeTree = (row) =>
  row !== null && typeof row === 'object' && row.ok === true && !ADVISORY_KINDS.includes(row.kind) && !PARTIAL_SCOPES.includes(row.scope)
