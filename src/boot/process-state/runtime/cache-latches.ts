
export class CacheLatchOwner {
  systemPromptSectionCache: Map<
    string,
    { key: string | null; value: string | null; byKey?: Map<string, string | null> }
  > = new Map()
}
