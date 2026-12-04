import { lookup } from 'node:dns/promises'
import { request } from 'node:http'

type TabHop = { url: string; status: number; location: string; headers: Headers }
export type TabVisit = { hops: TabHop[]; url: string; status: number; headers: Headers; body: string }

export async function visitAsTab(address: string, init: RequestInit = {}): Promise<TabVisit> {
  const hops: TabHop[] = []
  let url = address
  for (;;) {
    const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(10_000) }).catch(() => null)
    if (response === null) return { hops, url, status: 0, headers: new Headers(), body: '' }
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location !== null && hops.length < 5) {
      hops.push({ url, status: response.status, location, headers: response.headers })
      await response.arrayBuffer()
      url = new URL(location, url).href
      continue
    }
    return { hops, url, status: response.status, headers: response.headers, body: await response.text() }
  }
}

type HostAnswer = { status: number; location: string; body: string }

function askAt(hostname: string, url: URL, host: string): Promise<HostAnswer | null> {
  return new Promise(resolve => {
    const asked = request({ hostname, port: url.port, path: `${url.pathname}${url.search}`, method: 'GET', headers: { host } }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => { body += chunk })
      response.on('end', () => resolve({ status: response.statusCode ?? 0, location: response.headers.location ?? '', body }))
    })
    asked.on('error', () => resolve(null))
    asked.end()
  })
}

async function askUnderHost(address: string, host: string): Promise<HostAnswer> {
  const url = new URL(address)
  const name = url.hostname.replace(/^\[|\]$/g, '')
  const found = await lookup(name, { all: true }).catch(() => [])
  for (const hostname of found.length > 0 ? found.map(row => row.address) : [name]) {
    const answer = await askAt(hostname, url, host)
    if (answer !== null) return answer
  }
  return { status: 0, location: '', body: '' }
}

export async function visitUnderHost(address: string, host: string): Promise<{ hop: number; status: number; body: string }> {
  const first = await askUnderHost(address, host)
  if (first.status < 300 || first.status >= 400 || first.location === '') return { hop: first.status, status: first.status, body: first.body }
  const page = await askUnderHost(new URL(first.location, address).href, host)
  return { hop: first.status, status: page.status, body: page.body }
}

export const SIGN_IN_PAGE_HEADERS: Record<string, string> = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store, max-age=0',
  pragma: 'no-cache',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
}

const REDIRECT_HEADERS = ['cache-control', 'pragma', 'referrer-policy', 'x-content-type-options', 'x-frame-options'] as const

export function headerFaults(visit: TabVisit): string[] {
  const faults: string[] = []
  for (const [name, want] of Object.entries(SIGN_IN_PAGE_HEADERS)) {
    const got = visit.headers.get(name)
    if (got !== want) faults.push(`page header ${name} is ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`)
  }
  for (const hop of visit.hops) {
    if (hop.status !== 303) faults.push(`the callback answered ${hop.status}, wanted 303`)
    if (!/^\/done\/[0-9a-f]{16}$/.test(hop.location)) faults.push(`the callback redirected to ${JSON.stringify(hop.location)}, wanted /done/<16 hex>`)
    for (const name of REDIRECT_HEADERS) {
      const got = hop.headers.get(name)
      if (got !== SIGN_IN_PAGE_HEADERS[name]) faults.push(`redirect header ${name} is ${JSON.stringify(got)}, wanted ${JSON.stringify(SIGN_IN_PAGE_HEADERS[name])}`)
    }
  }
  if (/[?#]/.test(visit.url)) faults.push(`the final address ${JSON.stringify(visit.url)} carries a query or a fragment`)
  return faults
}

const INSIDE_ADDRESSES = ['http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xhtml', 'http://www.w3.org/1999/xlink']
const FORBIDDEN: ReadonlyArray<readonly [RegExp, string]> = [
  [/<script/i, 'carries a script'],
  [/@import/i, 'imports a stylesheet'],
  [/<link\b/i, 'links a file'],
  [/<iframe|<object|<embed/i, 'embeds a frame or object'],
  [/\son[a-z]+\s*=/i, 'carries an inline event handler'],
  [/url\(\s*(?!['"]?data:)/i, 'loads a url() that is not data:'],
  [/<img\b(?![^>]*src=["']data:)/i, 'loads an image that is not data:'],
  [/[?&](code|state)=/i, 'carries a code or state parameter'],
]
const REQUIRED: ReadonlyArray<readonly [RegExp, string]> = [
  [/<html[^>]*\slang=/i, 'no lang on <html>'],
  [/<title>[^<]+<\/title>/i, 'no <title>'],
  [/<meta[^>]*name=["']viewport/i, 'no viewport meta'],
  [/prefers-reduced-motion/i, 'no reduced-motion rule'],
  [/role=["'](status|alert)["']/i, 'no status or alert role'],
]

export function pageFaults(page: string): string[] {
  const faults: string[] = []
  const size = Buffer.byteLength(page, 'utf8')
  if (size > 16384) faults.push(`${size} bytes, over 16384`)
  for (const found of page.matchAll(/https?:\/\/[^\s"'<>)]+/g)) {
    if (!INSIDE_ADDRESSES.some(inside => found[0].startsWith(inside))) faults.push(`names an outside address ${found[0].slice(0, 60)}`)
  }
  for (const [pattern, why] of FORBIDDEN) if (pattern.test(page)) faults.push(why)
  for (const [pattern, why] of REQUIRED) if (!pattern.test(page)) faults.push(why)
  const chosen = /<meta[^>]*name=["']color-scheme["'][^>]*content=["'](dark|light)["']/i.exec(page)?.[1]
  const switches = /prefers-color-scheme/i.test(page)
  if (chosen !== undefined && switches) faults.push(`chooses ${chosen} and still switches on prefers-color-scheme`)
  if (chosen === undefined && !switches) faults.push('no light and dark')
  return faults
}

export function rootVars(page: string, prefers: 'light' | 'dark'): Record<string, string> {
  const vars: Record<string, string> = {}
  const walk = (text: string): void => {
    let at = 0
    for (let open = text.indexOf('{', at); open >= 0; open = text.indexOf('{', at)) {
      let close = open + 1
      for (let depth = 1; close < text.length && depth > 0; close++) depth += text[close] === '{' ? 1 : text[close] === '}' ? -1 : 0
      const prelude = text.slice(at, open).trim()
      const inner = text.slice(open + 1, close - 1)
      if (prelude === ':root') {
        for (const declaration of inner.split(';')) {
          const colon = declaration.indexOf(':')
          const name = declaration.slice(0, colon).trim()
          if (colon > 0 && (name.startsWith('--') || name === 'color-scheme')) vars[name] = declaration.slice(colon + 1).trim()
        }
      }
      if (prelude.startsWith('@media') && /prefers-color-scheme:\s*(light|dark)/.exec(prelude)?.[1] === prefers) walk(inner)
      at = close
    }
  }
  walk(/<style>([\s\S]*?)<\/style>/.exec(page)?.[1] ?? '')
  return vars
}

export function outsideLook(page: string): string {
  return page.replace(/<style>[\s\S]*?<\/style>/, '<style></style>').replace(/<meta name="color-scheme" content="[^"]*">/, '<meta name="color-scheme">')
}

export function markupOf(page: string): string {
  return page.replace(/>[^<]*</g, '><')
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }

function unescaped(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (whole, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (decimal !== undefined) return String.fromCodePoint(Number(decimal))
    if (hex !== undefined) return String.fromCodePoint(Number.parseInt(hex, 16))
    return NAMED[(name ?? '').toLowerCase()] ?? whole
  })
}

export function textOf(fragment: string): string {
  return unescaped(fragment.replace(/<[^>]+>/g, ' '))
}

const CREAM_WORDS = ['ivory', 'beige', 'cornsilk', 'oldlace', 'linen', 'floralwhite', 'seashell', 'antiquewhite', 'papayawhip', 'blanchedalmond', 'wheat', 'moccasin', 'bisque', 'navajowhite', 'lemonchiffon', 'lightyellow', 'cream']

function creamy(red: number, green: number, blue: number): boolean {
  return red >= 230 && green >= 220 && blue >= 190 && red - blue >= 4 && green > blue
}

function hexColour(code: string): [number, number, number] | null {
  const digits = code.slice(1)
  const six = digits.length === 3 ? [...digits].map(digit => digit + digit).join('') : digits
  if (six.length !== 6) return null
  return [Number.parseInt(six.slice(0, 2), 16), Number.parseInt(six.slice(2, 4), 16), Number.parseInt(six.slice(4, 6), 16)]
}

export function ownerRuleFaults(page: string): string[] {
  const faults: string[] = []
  const css = [...page.matchAll(/<style[^>]*>(.*?)<\/style>/gis)].map(found => found[1]).join('\n')
  const body = /<body[^>]*>(.*)<\/body>/is.exec(page)?.[1] ?? page
  const bodyNoArt = body.replace(/<svg\b[^>]*>.*?<\/svg>/gis, ' ')
  const visible = textOf(bodyNoArt)
  const title = unescaped(/<title[^>]*>(.*?)<\/title>/is.exec(page)?.[1] ?? '')

  for (const button of body.matchAll(/<button\b[^>]*>(.*?)<\/button>/gis)) {
    if (/[→←↑↓↗↘➜➔⟶»]/.test(unescaped(button[1]!)) || /&[lrud]arr;|&#859[2-4];/i.test(button[1]!)) faults.push('rule 1 - arrow glyph inside <button>')
  }
  if (/[·•⋅∙]/.test(visible) || /[·•⋅∙]/.test(title)) faults.push('rule 2 - little dot separator between words')
  if (/content\s*:\s*["'][^"']*[·•⋅∙][^"']*["']/.test(css)) faults.push('rule 2 - CSS content inserts little dot between words')
  if (/class\s*=\s*["'][^"']*\b(eyebrow|kicker|overline)\b/i.test(body)) faults.push('rule 3 - eyebrow/kicker element present')
  for (const declared of css.matchAll(/((?:background(?:-color)?|--(?:bg|card|well|surface|panel|page-bg|emblem-bg|sheet-bg)[a-z0-9-]*)\s*:\s*([^;}\n]+))/gi)) {
    const value = declared[2]!.trim()
    for (const word of CREAM_WORDS) if (new RegExp(`\\b${word}\\b`).test(value.toLowerCase())) faults.push(`rule 4 - cream background keyword '${word}' in '${declared[1]!.trim()}'`)
    for (const hex of value.matchAll(/#[0-9a-fA-F]{3,6}\b/g)) {
      const colour = hexColour(hex[0])
      if (colour !== null && creamy(...colour)) faults.push(`rule 4 - cream background colour ${hex[0]} in '${declared[1]!.trim()}'`)
    }
    for (const rgb of value.matchAll(/rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)/gi)) {
      if (creamy(Number(rgb[1]), Number(rgb[2]), Number(rgb[3]))) faults.push(`rule 4 - cream background colour rgb(${rgb[1]},${rgb[2]},${rgb[3]})`)
    }
  }
  const italicClasses = [...css.matchAll(/\.([a-zA-Z0-9_-]+)\s*\{[^}]*font-style\s*:\s*italic/gis)].map(found => found[1]!)
  for (const headline of body.matchAll(/<h[12]\b([^>]*)>(.*?)<\/h[12]>/gis)) {
    const inside = `${headline[1]}${headline[2]}`
    if (/<(em|i)\b|font-style\s*:\s*italic/i.test(inside)) faults.push('rule 5 - italic inside headline')
    for (const name of italicClasses) if (new RegExp(`class\\s*=\\s*["'][^"']*\\b${name}\\b`).test(inside)) faults.push(`rule 5 - italic class '.${name}' inside headline`)
  }
  if (/[✨✦✧✴✳✶✷✸✹★☆]/u.test(`${visible}${title}`) || /\bsparkle/i.test(page)) faults.push('rule 6 - sparkle icon or class')
  const main = /<main\b([^>]*)>/i.exec(body)
  if (main !== null) {
    const classes = (/class\s*=\s*["']([^"']+)["']/i.exec(main[1]!)?.[1] ?? '').split(/\s+/).filter(Boolean)
    if (classes.some(name => name.toLowerCase() === 'card' || name.toLowerCase().split('-').includes('card'))) faults.push('rule 7 - <main> wraps the page in a card')
    for (const name of classes) {
      const rule = new RegExp(`\\.${name}\\s*\\{([^}]+)\\}`, 's').exec(css)?.[1]
      if (rule !== undefined && /border-radius\s*:/i.test(rule) && (/box-shadow\s*:/i.test(rule) || (/border\s*:/i.test(rule) && /background\s*:/i.test(rule)))) faults.push(`rule 7 - <main class='${name}'> styled as a boxed card`)
    }
  }
  if (/\bquiet\b/i.test(`${visible} ${title}`)) faults.push("rule 8 - contains the word 'quiet'")
  for (const heading of bodyNoArt.matchAll(/<h[1-6]\b[^>]*>(.*?)<\/h[1-6]>/gis)) {
    const words = textOf(heading[1]!).trim()
    if (/^(?:0?\d+[.):-]\s+|\d+\s*\/\s*\d+\b)/.test(words)) faults.push(`rule 9 - numbered heading '${words.slice(0, 40)}'`)
  }
  if (/@keyframes\s+[a-z0-9_-]*(pulse|blink|ping|breathe|throb|flash)/i.test(css)) faults.push('rule 10 - pulsing keyframe animation')
  if (/animation(?:-name)?\s*:[^;]*(pulse|blink|ping|breathe|throb|flash)/i.test(css)) faults.push('rule 10 - pulsing animation property')
  if (/animation\s*:[^;]*\binfinite\b/i.test(css)) faults.push('rule 10 - infinite pulsing/looping animation')
  if (/blur\s*\(|backdrop-filter\s*:|<feGaussianBlur/i.test(`${css}${body}`)) faults.push('rule 11 - blur filter present')
  if (/radial-gradient\s*\(/i.test(css)) faults.push('rule 11 - radial-gradient glow present')
  if (/instrument\s*serif/i.test(page)) faults.push('rule 12 - references Instrument Serif')
  if (/border-(?:left|inline-start)(?:-width)?\s*:\s*[1-9]/i.test(css) || /border-(?:left|inline-start)-color\s*:/i.test(css)) faults.push('rule 13 - coloured left border')
  if (/grid-template-columns\s*:\s*(?:repeat\(\s*3\s*,|1fr\s+1fr\s+1fr)/i.test(css)) faults.push('rule 14 - three-column card row')
  const headlineAt = body.toLowerCase().indexOf('<h1')
  if (headlineAt !== -1 && /class\s*=\s*["'][^"']*\b(pill|badge|chip|status-pill|status-badge)\b/i.test(body.slice(0, headlineAt))) faults.push('rule 15 - pill or badge above the headline')
  if (/\breal\b/i.test(`${visible} ${title}`)) faults.push("rule 16 - contains the word 'real'")
  if (/\b(?:99\.9+%|10x\b|\d+%\s+(?:faster|better|more|less|uptime))/i.test(visible)) faults.push('rule 17 - stat marketing claim detected')
  for (const block of bodyNoArt.matchAll(/<(?:p|h[1-6]|li|footer|blockquote|dd)\b[^>]*>(.*?)<\/(?:p|h[1-6]|li|footer|blockquote|dd)>/gis)) {
    const prose = textOf(block[1]!).replace(/\s+/g, ' ').trim().replaceAll('\u2011', '-')
    for (const sentence of prose.matchAll(/([^.!?]+[.!?])(?:\s+|$)/g)) {
      const said = sentence[1]!.trim()
      if (said.includes('@') && !said.includes(' ')) continue
      if ((said.match(/[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g) ?? []).length === 2) faults.push(`rule 18 - two-word sentence '${said}'`)
    }
  }
  if (/animation-timeline\s*:|\b(?:scroll|view)\(\s*\)|IntersectionObserver|data-aos|scroll-fade|fade-on-scroll|reveal-on-scroll/i.test(page)) faults.push('rule 19 - fade tied to scroll')
  if (/<feTurbulence|\bdither(?:ing|ed)?\b|\bbayer\b|\bhalftone\b|repeating-conic-gradient/i.test(page)) faults.push('rule 20 - dither pattern present')
  return faults
}
