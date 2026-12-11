declare module 'bun' {
  interface TranspilerOptions {
    minify?: boolean | { whitespace?: boolean; syntax?: boolean; identifiers?: boolean }
  }
}

export {}
