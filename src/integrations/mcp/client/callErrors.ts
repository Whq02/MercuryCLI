export class McpAuthError extends Error {
  constructor(
    public readonly serverName: string,
    message: string,
  ) {
    super(message)
    this.name = 'McpAuthError'
  }
}

export class McpToolCallError extends Error {
  constructor(
    message: string,
    public readonly mcpMeta?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'McpToolCallError'
  }
}
