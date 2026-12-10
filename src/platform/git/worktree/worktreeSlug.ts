const MAX_SLUG_LENGTH = 64

export function validateWorktreeSlug(slug: string): void {
  if (slug.length > MAX_SLUG_LENGTH) {
    throw new Error(`Worktree name exceeds the ${MAX_SLUG_LENGTH}-character limit (${slug.length})`)
  }
  for (const segment of slug.split(/\//)) {
    if (segment === '.' || segment === '..') {
      throw new Error(`Worktree name "${slug}" contains a "." or ".." segment`)
    }
    if (segment.length === 0 || !/^[A-Za-z0-9._-]+$/.test(segment)) {
      throw new Error(
        `Worktree name "${slug}" is invalid: each slash-separated segment must be non-empty and may contain only letters, digits, dots, underscores and dashes`,
      )
    }
  }
}
