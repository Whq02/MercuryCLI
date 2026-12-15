#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import sharp from 'sharp'

const ROOT = join(import.meta.dir, '..', '..')
const CELL_W = 8
const CELL_H = 16
const FONT = 13
const BG = '#0d181b'
const FG = '#e8e0d8'
const NAMED: Record<string, string> = {
  black: '#000000', red: '#c0392b', green: '#27ae60', yellow: '#d4a017', brown: '#d4a017',
  blue: '#2e6da4', magenta: '#9b59b6', cyan: '#3f7e96', white: '#ccd6d0',
  brightblack: '#5e6d68', brightred: '#de4a35', brightgreen: '#2ecc71',
  brightyellow: '#f1c40f', brightbrown: '#f1c40f', brightblue: '#5dade2', brightmagenta: '#bb8fce',
  brightcyan: '#7fd6e6', brightwhite: '#ffffff',
}

type Cell = { c: string; fg: string; bg: string; bold: boolean; rev: boolean }

function arg(flag: string, fallback: string): string {
  const at = process.argv.indexOf(flag)
  return at >= 0 ? (process.argv[at + 1] ?? fallback) : fallback
}

function fail(why: string): never {
  console.error('render-tui: ' + why)
  process.exit(1)
}

function colour(name: string, fallback: string): string {
  if (!name || name === 'default') return fallback
  if (/^[0-9a-fA-F]{6}$/.test(name)) return '#' + name
  return NAMED[name.toLowerCase()] ?? fallback
}

function projectKeys(dir: string): string[] {
  const keys = [dir, realpathSync(dir).normalize('NFC')]
  const probe = spawnSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const common = probe.status === 0 ? probe.stdout.trim() : ''
  if (common !== '') keys.push(realpathSync(basename(common) === '.git' ? dirname(common) : common).normalize('NFC'))
  return [...new Set(keys)]
}

function rect(x: number, y: number, height: number, fill: string, lower = false): string {
  return '<rect x="' + x * CELL_W + '" y="' + (y * CELL_H + (lower ? CELL_H / 2 : 0)) + '" width="' + CELL_W + '" height="' + height + '" fill="' + fill + '"/>'
}

async function paint(grid: Cell[][], cols: number, rows: number, out: string): Promise<void> {
  const escaped = (text: string): string => text.replace(/[<>&]/g, mark => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[mark]!)
  let rects = ''
  let texts = ''
  grid.forEach((line, y) => line.forEach((cell, x) => {
    const bg = colour(cell.rev ? cell.fg : cell.bg, cell.rev ? FG : BG)
    const fg = colour(cell.rev ? cell.bg : cell.fg, cell.rev ? BG : FG)
    if (bg !== BG) rects += rect(x, y, CELL_H, bg)
    if (cell.c === '▀') rects += rect(x, y, CELL_H / 2, fg)
    else if (cell.c === '▄') rects += rect(x, y, CELL_H / 2, fg, true)
    else if (cell.c && cell.c !== ' ') texts += '<text x="' + x * CELL_W + '" y="' + (y * CELL_H + FONT) + '" fill="' + fg + '"' + (cell.bold ? ' font-weight="bold"' : '') + '>' + escaped(cell.c) + '</text>'
  }))
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + cols * CELL_W + '" height="' + rows * CELL_H + '"><rect width="100%" height="100%" fill="' + BG + '"/><style>text{font-family:\'SF Mono\',Menlo,monospace;font-size:' + FONT + 'px}</style>' + rects + texts + '</svg>'
  await sharp(Buffer.from(svg)).png().toFile(out)
}

const scenario = arg('--scenario', 'boot')
const cols = Number(arg('--cols', '120'))
const rows = Number(arg('--rows', '44'))
const out = arg('--out', join(tmpdir(), 'tui-' + cols + '.png'))
if (scenario !== 'boot' && !scenario.startsWith('/')) fail('unknown scenario "' + scenario + '": boot shows the opening screen, and a slash command (/health, /model) opens a chat and runs it')
if (process.platform === 'win32') fail('the capture needs a POSIX terminal')
const bundle = join(ROOT, 'dist', 'mercury.mjs')
if (!existsSync(bundle)) fail(bundle + ' is not built: run bun run build.ts')

const home = mkdtempSync(join(tmpdir(), 'render-tui-'))
try {
  const config = join(home, 'config')
  mkdirSync(config)
  writeFileSync(join(config, '.mercury.json'), JSON.stringify({
    theme: 'dark',
    hasCompletedOnboarding: true,
    switchboardCapacity: { askedAt: 0, allowed: true, recommendedSeats: 5 },
    projects: Object.fromEntries(projectKeys(ROOT).map(key => [key, { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true }])),
  }))
  const grid = join(home, 'grid.json')
  const plan = join(home, 'capture.json')
  writeFileSync(plan, JSON.stringify({
    argv: [arg('--node', 'node'), bundle],
    cwd: ROOT,
    cols,
    rows,
    sends: scenario === 'boot' ? [] : ['\r', scenario + '\r'],
    quietMs: 1500,
    ceilingMs: 30000,
    out: grid,
  }))
  const env: NodeJS.ProcessEnv = { ...process.env, MERCURY_CONFIG_DIR: config, MERCURY_FULLSCREEN: '1', MERCURY_REDUCED_MOTION: '1', TERM: 'xterm-256color' }
  delete env.MERCURY_HOME
  const ran = spawnSync(existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3', [join(import.meta.dir, 'vshot.py'), plan], { encoding: 'utf8', env, timeout: 40000 })
  if (ran.error || ran.status !== 0 || !existsSync(grid)) throw new Error(ran.error ? String(ran.error) : ran.stderr.trim() || 'the capture ended with status ' + ran.status)
  const captured = JSON.parse(readFileSync(grid, 'utf8')) as { grid: Cell[][] }
  await paint(captured.grid, cols, rows, out)
  console.log(out)
} catch (error) {
  console.error('render-tui: ' + (error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
} finally {
  rmSync(home, { recursive: true, force: true })
}
