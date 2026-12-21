;(() => {
  const { Parser, Language } = module.exports
  const { zstdDecompressSync } = require('node:zlib')
  const { once } = require('node:events')
  const { setFlagsFromString } = require('node:v8')
  const canHold = ![...process.execArgv, process.env.NODE_OPTIONS || ''].some(arg => /liftoff|wasm[-_](?:tier[-_]up|dynamic[-_]tiering)/.test(arg))
  const languages = new Map()
  let parser

  function encode(tree, text, language, fresh, types) {
    const root = tree.rootNode
    const check = root.hasError
    const valid = !check && types.length === 1 && types[0] === 'ERROR'
    const words = new Uint32Array(valid ? 8 : root.descendantCount * 8)
    let offsets
    if (Buffer.byteLength(text) !== text.length) {
      offsets = new Uint32Array(text.length + 1)
      let at = 0
      for (let i = 0; i < text.length; i++) {
        const scalar = text.codePointAt(i)
        offsets[i] = at
        if (scalar > 65535) offsets[++i] = at
        at += scalar < 128 ? 1 : scalar < 2048 ? 2 : scalar <= 65535 ? 3 : 4
      }
      offsets[text.length] = at
    }
    let p = 0
    function write(node, field, parent) {
      const start = node.startIndex
      const end = node.endIndex
      const finish = node.endPosition
      words[p++] = node.typeId | (field << 16)
      words[p++] = (parent << 4) | node.isNamed | (node.isExtra << 1) | (start === end && node.isMissing ? 4 : 0) | (check && node.hasError ? 8 : 0)
      words[p++] = offsets ? offsets[start] : start
      words[p++] = offsets ? offsets[end] : end
      words[p++] = node.startPosition.row
      words[p++] = node.startPosition.column
      words[p++] = finish.row
      words[p++] = finish.column
    }
    function subtree(top, parent) {
      const cursor = top.walk()
      try {
        walk: for (;;) {
          write(cursor.currentNode, cursor.currentFieldId, parent)
          if (cursor.gotoFirstChild()) {
            parent = p / 8
            continue
          }
          while (!cursor.gotoNextSibling()) {
            if (!cursor.gotoParent()) break walk
            parent = words[(parent - 1) * 8 + 1] >>> 4
          }
        }
      } finally {
        cursor.delete()
      }
    }
    if (valid) {
      write(root, 0, 0)
    } else if (check || !types.length || types.includes(root.type)) {
      subtree(root, 0)
    } else {
      write(root, 0, 0)
      let end = -1
      for (const node of root.descendantsOfType(types)) {
        if (node.startIndex < end || !node.isNamed) continue
        end = node.endIndex
        subtree(node, 1)
      }
    }
    const table = fresh ? { name: language.name || '', types: Array.from(language.types, t => t || 'ERROR'), fields: language.fields.map(f => f || '') } : {}
    return [Buffer.from(JSON.stringify(table) + '\n'), Buffer.from(words.buffer, 0, p * 4)]
  }

  function load(bytes) {
    return Language.load(bytes.readUInt32LE(0) === 0xfd2fb528 ? zstdDecompressSync(bytes) : bytes)
  }

  function parseText(lang, text, held) {
    try {
      if (held) setFlagsFromString('--no-wasm-tier-up --no-wasm-dynamic-tiering')
      parser.setLanguage(lang)
      return parser.parse(text)
    } finally {
      if (held) setFlagsFromString('--wasm-tier-up --wasm-dynamic-tiering')
    }
  }

  async function parse(packet) {
    const eol = packet.indexOf(10)
    const [name, runtime, grammar, types, baseline, warmup] = JSON.parse(packet.toString('utf8', 0, eol))
    const start = eol + 1
    if (!parser) {
      await Parser.init({ wasmBinary: packet.subarray(start, start + runtime) })
      parser = new Parser()
    }
    let lang = languages.get(name)
    if (!lang) {
      const bytes = packet.subarray(start + runtime, start + runtime + grammar)
      lang = await load(bytes)
      languages.set(name, lang)
    }
    const offset = start + runtime + grammar
    const held = baseline && canHold
    if (held && warmup) {
      const python = await load(packet.subarray(offset, offset + warmup))
      languages.set('python', python)
      parseText(python, 'def warm(a):\n    return [a, "s", 1.5]\n\nwarm(\n', false).delete()
    }
    const text = packet.toString('utf8', offset + warmup)
    const tree = parseText(lang, text, held)
    try {
      return encode(tree, text, lang, grammar !== 0, types)
    } finally {
      tree.delete()
    }
  }

  async function run() {
    const stream = process.stdin[Symbol.asyncIterator]()
    let data = Buffer.alloc(0)
    for (;;) {
      let end
      while ((end = data.indexOf('\r\n\r\n')) < 0) {
        const more = await stream.next()
        if (more.done) return
        data = data.length ? Buffer.concat([data, more.value]) : more.value
      }
      const size = Number(data.toString('ascii', 16, end))
      data = data.subarray(end + 4)
      if (data.length < size) {
        const parts = [data]
        let n = data.length
        while (n < size) {
          const more = await stream.next()
          if (more.done) return
          parts.push(more.value)
          n += more.value.length
        }
        data = Buffer.concat(parts, n)
      }
      const [head, body] = await parse(data.subarray(0, size))
      data = data.subarray(size)
      process.stdout.write(`Content-Length: ${head.length + body.length}\r\n\r\n`)
      process.stdout.write(head)
      if (!process.stdout.write(body)) await once(process.stdout, 'drain')
    }
  }
  run().catch(error => {
    process.stderr.write(String(error.message || error) + '\n')
    process.exit(1)
  })
})()
