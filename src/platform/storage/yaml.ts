export function parseYaml(input: string): unknown {
  const { parse } = require('yaml') as { parse: (s: string) => unknown }
  return parse(input)
}
