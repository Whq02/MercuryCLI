import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { lspToolchain } from '../lib/lspToolchain.ts'
import { relativeSlashed } from '../lib/platformPath.ts'
import { endProcessGroup, spawnInOwnGroup } from '../lib/processGroup.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}
const dist = resolve(arg('--dist') ?? join(root, 'dist/mercury.mjs'))
const node = Bun.which('node')!
if (!existsSync(dist)) throw new Error(`Build the product first: ${dist}`)
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'rust-move-')))
const model = 'qwen3.5:9b'

const FILES: Record<string, string> = {
  'Cargo.toml': '[package]\nname = "geometry"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\n',
  'src/lib.rs': `mod legacy;
pub mod nested {
    pub mod deep;
}
mod report;
mod shapes;
pub mod units;

mod fences;

pub use shapes::area;

pub fn summary() -> String {
    report::describe(&shapes::unit_square())
}

pub fn extras() -> (u32, u32, f64, String) {
    (
        legacy::use_it(),
        fences::fence_len(),
        shapes::doubled(&shapes::unit_square()),
        shapes::render(&shapes::unit_square()),
    )
}

pub fn per_unit() -> f64 {
    report::per_unit()
}

pub fn more() -> (String, &'static str, f64) {
    let square = shapes::unit_square();
    (
        shapes::tag_text(&shapes::tag(&square)).to_string(),
        report::sized(&square),
        report::measured(&square),
    )
}
`,
  'src/shapes.rs': `use crate::units::Meters;
use std::fmt::Write;

const SCALE: f64 = 2.0;

/// A square with one side length.
#[derive(Debug, Clone, PartialEq)]
pub struct Square {
    pub side: Meters,
    label: String,
}

impl Square {
    pub fn new(side: f64) -> Self {
        Square {
            side: Meters(side),
            label: String::from("square"),
        }
    }

    pub fn label(&self) -> &str {
        &self.label
    }
}

fn scaled(x: f64) -> f64 {
    x * SCALE
}

pub(crate) fn perimeter(s: &Square) -> f64 {
    4.0 * s.side.0
}

pub fn area(s: &Square) -> f64 {
    s.side.0 * s.side.0
}

pub(super) fn unit_square() -> Square {
    Square::new(1.0)
}

pub fn render(s: &Square) -> String {
    let mut out = String::new();
    write!(out, "{} {} {}", s.label(), perimeter(s), area(s)).unwrap();
    out
}

pub fn doubled(s: &Square) -> f64 {
    scaled(perimeter(s))
}

pub const SIDES: u32 = 4;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Small,
    Large,
}

pub trait Measured {
    fn measure(&self) -> f64;
}

impl Measured for Square {
    fn measure(&self) -> f64 {
        area(self)
    }
}

pub struct Tag(String);

pub fn tag(s: &Square) -> Tag {
    Tag(s.label().to_string())
}

pub fn tag_text(t: &Tag) -> &str {
    &t.0
}

pub fn kind_of(s: &Square) -> Kind {
    if s.side.0 > 1.0 {
        Kind::Large
    } else {
        Kind::Small
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn perimeter_of_unit() {
        assert_eq!(perimeter(&Square::new(1.0)), 4.0);
        assert_eq!(crate::shapes::area(&unit_square()), 1.0);
    }
}
`,
  'src/units.rs': `#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Meters(pub f64);

pub fn zero() -> Meters {
    Meters(0.0)
}

pub fn padded(x: f64) -> f64 {
    let perimeter = x + 1.0;
    perimeter * 2.0
}
`,
  'src/fences.rs': `use crate::legacy::*;

pub fn fence_len() -> u32 {
    perimeter() + Fence { perimeter: 1 }.perimeter
}
`,
  'src/report.rs': `use crate::shapes::Kind::*;
use crate::shapes::Measured;
use crate::shapes::{perimeter, Square};

#[cfg(test)]
use crate::shapes::area;

pub fn describe(s: &Square) -> String {
    let perimeter_text = perimeter(s).to_string();
    let area = crate::shapes::area(s);
    format!("{} {} {}", s.label(), perimeter_text, area)
}

pub fn sized(s: &Square) -> &'static str {
    match crate::shapes::kind_of(s) {
        Small => "small",
        Large => "large",
    }
}

pub fn measured(s: &Square) -> f64 {
    s.measure() * f64::from(crate::shapes::SIDES)
}

macro_rules! per {
    ($square:expr) => {
        $crate::shapes::perimeter($square)
    };
}

pub fn per_unit() -> f64 {
    per!(&crate::shapes::unit_square())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn describes() {
        assert_eq!(describe(&Square::new(2.0)), "square 8 4");
        assert_eq!(area(&Square::new(2.0)), 4.0);
    }
}
`,
  'src/legacy.rs': `pub struct Fence {
    pub perimeter: u32,
}

pub fn perimeter() -> u32 {
    Fence { perimeter: 3 }.perimeter
}

pub fn use_it() -> u32 {
    let perimeter = perimeter();
    perimeter + 1
}
`,
  'src/nested/deep.rs': `pub fn depth() -> u8 {
    2
}
`,
  'src/orphan.rs': `pub fn lost() {}
`,
  'tests/outside.rs': `#[test]
fn area_from_outside() {
    let square = geometry::units::zero();
    assert_eq!(square.0, 0.0);
    assert_eq!(geometry::summary(), "square 4 1");
}
`,
}

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail.slice(0, 2000)}` : ''}`)
}
type Frame = Record<string, any>
type Call = { name: string; input: Record<string, unknown> }
type Step = (previous: string, cwd: string) => Call
let steps: Step[] = []
let seen: Array<{ messages: Frame[] }> = []
let project = ''
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', chunk => { raw += String(chunk) })
  req.on('end', () => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: model, owned_by: 'vllm', max_model_len: 262144 }] }))
      return
    }
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST') {
      res.writeHead(404)
      res.end('{}')
      return
    }
    const body = JSON.parse(raw) as { model: string; messages: Frame[] }
    seen.push(body)
    const previous = String(body.messages.filter(message => message.role === 'tool').at(-1)?.content ?? '')
    const call = steps[seen.length - 1]?.(previous, project)
    const sse = (delta: unknown, finish: string | null = null): string => `data: ${JSON.stringify({
      model: body.model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(finish ? { usage: { prompt_tokens: 100, completion_tokens: 10 } } : {}),
    })}\n\n`
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(sse({ role: 'assistant' }) + sse(call
      ? { tool_calls: [{ index: 0, id: `call_${seen.length}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } }] }
      : { content: 'RUST-MOVE-DONE' }) + sse({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
  })
})
await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

const at = (cwd: string, file: string, pattern: string): { line: number; character: number } => {
  const lines = readFileSync(join(cwd, file), 'utf8').split('\n')
  const line = lines.findIndex(text => new RegExp(pattern).test(text))
  const match = new RegExp(pattern).exec(lines[line]!)!
  return { line: line + 1, character: match.index + match[0].length - match[1]!.length + 1 }
}
const planOf = (text: string): string => /plan: (lsp-[0-9a-f]+)/.exec(text)?.[1] ?? 'no-plan'
const load: Step = () => ({ name: 'ToolSearch', input: { query: 'select:LspMoveSymbol' } })
const move = (file: string, pattern: string, target: string, apply = false): Step => (previous, cwd) => ({
  name: 'LspMoveSymbol',
  input: { filePath: join(cwd, file), ...at(cwd, file, pattern), targetPath: join(cwd, target), ...(apply ? { apply: true, plan: planOf(previous) } : {}) },
})
const files = (cwd: string): Map<string, string> => {
  const found = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) {
        if (name !== 'target') walk(path)
      } else if (name !== 'Cargo.lock') found.set(relativeSlashed(cwd, path), readFileSync(path, 'utf8'))
    }
  }
  walk(cwd)
  return found
}
const untouched = (cwd: string, ...names: string[]): boolean => names.every(name => readFileSync(join(cwd, name), 'utf8') === FILES[name])
const watched = (seen: boolean[], step: Step): Step => (previous, cwd) => {
  seen.push(pristine(cwd))
  return step(previous, cwd)
}
const pristine = (cwd: string, expected: Record<string, string> = FILES): boolean => {
  const now = files(cwd)
  return now.size === Object.keys(expected).length && Object.entries(expected).every(([name, text]) => now.get(name) === text)
}
const variant = (...changes: Array<[string, string, string]>): Record<string, string> => {
  const fixture = { ...FILES }
  for (const [file, from, to] of changes) fixture[file] = fixture[file]!.replace(from, to)
  return fixture
}

try {
  const toolchain = lspToolchain(scratch, dirname(node) + delimiter + (process.env.PATH ?? ''))
  const ready = !!toolchain.rust && toolchain.available('rust-analyzer', ['--version']) && toolchain.available('cargo-fmt', ['--version'])
  if (!ready) {
    noteProofSkip('prove-slow-rust-move-into-module', 'no usable rust-analyzer, rustfmt and Cargo toolchain in the scratch environment')
  } else {
    const version = spawnSync('rust-analyzer', ['--version'], { env: toolchain.env, encoding: 'utf8' }).stdout.trim()
    console.log(`[INFO] ${toolchain.rust}; ${version}`)
    const cargoEnv = { ...toolchain.env, HOME: scratch, CARGO_TARGET_DIR: join(scratch, 'target') }
    const cargo = (cwd: string, ...args: string[]) => spawnSync('cargo', args, { cwd, env: cargoEnv, encoding: 'utf8', timeout: 300_000 })
    const builds = (label: string, cwd: string): void => {
      const checked = cargo(cwd, 'check', '--all-targets', '--offline')
      const built = cargo(cwd, 'build', '--offline')
      const tested = cargo(cwd, 'test', '--offline')
      const formatted = cargo(cwd, 'fmt', '--check')
      check(`${label}: cargo check, build and test pass with no warning, and cargo fmt --check is clean`, checked.status === 0 && built.status === 0 && tested.status === 0 && formatted.status === 0 && !/^warning/m.test(checked.stderr + built.stderr) && /test result: ok\. 2 passed/.test(tested.stdout) && /test result: ok\. 1 passed/.test(tested.stdout),
        [checked, built, tested, formatted].map(run => `${run.status}: ${(run.stderr + run.stdout).split('\n').filter(line => /^(warning|error)|-->|test result|^Diff in/.test(line)).join(' / ')}`).join(' | '))
    }
    const outside = (label: string, cwd: string, statement: string): void => {
      writeFileSync(join(cwd, 'tests/old_path.rs'), `#[test]\nfn old_path() {\n    ${statement}\n}\n`)
      const tested = cargo(cwd, 'test', '--offline', '--test', 'old_path')
      check(`${label}: another crate still reaches the item by its old public path`, tested.status === 0 && /test result: ok\. 1 passed/.test(tested.stdout), `${tested.status}: ${(tested.stderr + tested.stdout).split('\n').filter(line => /^(warning|error)|-->|test result/.test(line)).join(' / ')}`)
    }
    const scenario = async (name: string, script: Step[], { env: extra = {}, fixture = FILES, flags = [] }: { env?: NodeJS.ProcessEnv; fixture?: Record<string, string>; flags?: string[] } = {}) => {
      const cwd = join(scratch, name, 'project')
      const home = join(scratch, name, 'home')
      for (const [file, text] of Object.entries(fixture)) {
        mkdirSync(dirname(join(cwd, file)), { recursive: true })
        writeFileSync(join(cwd, file), text)
      }
      seedFirstRun(home, [cwd])
      steps = script
      seen = []
      project = cwd
      const env: NodeJS.ProcessEnv = {
        HOME: home, USERPROFILE: home, ...toolchain.env,
        TMPDIR: tmpdir(), TEMP: tmpdir(), TMP: tmpdir(), SYSTEMROOT: process.env.SYSTEMROOT,
        TERM: 'dumb', NO_COLOR: '1', MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file',
        MERCURY_DAEMON_DIR: join(home, 'daemon'), MERCURY_LOCAL_PROBE_TARGETS: `vllm=${base}`,
        MERCURY_BOOT_PREFLIGHT: '0', CARGO_HOME: process.env.CARGO_HOME ?? join(scratch, 'cargo'), ...extra,
      }
      const run = await new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
        const child = spawnInOwnGroup(node, [dist, 'run', 'Move the Rust items as scripted.', '--model', `local/${model}`, '--ephemeral', '--mode', 'implement', '--format', 'rows', ...flags], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
        let stdout = ''
        let stderr = ''
        const timer = setTimeout(() => endProcessGroup(child), 180_000)
        child.stdout!.on('data', chunk => { stdout += String(chunk) })
        child.stderr!.on('data', chunk => { stderr += String(chunk) })
        child.on('error', error => { clearTimeout(timer); endProcessGroup(child); reject(error) })
        child.on('close', code => { clearTimeout(timer); endProcessGroup(child); done({ code, stdout, stderr }) })
        child.stdin!.end('')
      })
      const out = arg('--out')
      if (out) {
        mkdirSync(out, { recursive: true })
        writeFileSync(join(out, `${name}-rows.jsonl`), run.stdout)
        writeFileSync(join(out, `${name}-stderr.txt`), run.stderr)
      }
      const frames: Frame[] = run.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))
      const results = frames.filter(frame => frame.type === 'tool_result')
      const result = (n: number): string => results.find(frame => frame.call_id === `call_${n}`)?.output ?? ''
      check(`${name}: the built run completes the scripted calls in order`, run.code === 0 && seen.length === script.length + 1 && results.map(frame => frame.call_id).join() === script.map((_, i) => `call_${i + 1}`).join() && frames.some(frame => frame.type === 'outcome' && frame.answer === 'RUST-MOVE-DONE'), `${run.code}: ${run.stderr.slice(0, 800)}`)
      return { cwd, result }
    }

    {
      const fixture = variant(['src/shapes.rs', 'pub const SIDES: u32 = 4;\n', 'pub const SIDES: u32 = 4;\n\npub fn hidden() -> f64 {\n    mystery!(perimeter(1.0))\n}\n'])
      const { cwd, result } = await scenario('unexpandable', [load, move('src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/report.rs', true)], { fixture })
      check('unexpandable: a use inside a macro rust-analyzer cannot expand is refused, and nothing is written', result(2).startsWith('Move failed: rust-analyzer cannot expand the macro call at src/shapes.rs:') && result(2).includes('which mentions perimeter') && pristine(cwd, fixture), result(2))
    }
    {
      const fixture = variant(['src/shapes.rs', 'pub const SIDES: u32 = 4;\n', 'pub const SIDES: u32 = 4;\n\nmacro_rules! twice {\n    ($s:expr) => {\n        perimeter($s) * 2.0\n    };\n}\n'])
      const { cwd, result } = await scenario('relative', [load, move('src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/report.rs', true)], { fixture })
      check('relative: a macro_rules! body that names the item without $crate:: is refused, and nothing is written', result(2).startsWith('Move failed: a macro_rules! body at src/shapes.rs:') && result(2).includes('names perimeter without a $crate:: path') && pristine(cwd, fixture), result(2))
    }
    {
      const { cwd, result } = await scenario('denied', [
        load,
        move('src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/units.rs', true),
        move('src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/report.rs', true),
        move('src/shapes.rs', 'pub fn (render)', 'src/units.rs', true),
      ], { flags: ['--block-tools', 'Read(/src/report.rs)', 'Read(/src/legacy.rs)'] })
      const quoted = (text: string) => text.includes('perimeter_text') || text.includes('Fence {')
      check('denied: a caller that may not be read refuses the move by name, quoting none of it', result(2).startsWith('Move failed: the move must read src/report.rs, and permission to read it was not granted') && !quoted(result(2)), result(2))
      check('denied: a target that may not be read refuses the move by name, quoting none of it', result(3).startsWith('Move failed: the move must read src/report.rs, and permission to read it was not granted') && !quoted(result(3)), result(3))
      check('denied: files that may not be read are named as unchecked, not skipped', result(4).startsWith('Move failed: cannot check every use of render without permission to read src/legacy.rs, src/report.rs') && !quoted(result(4)), result(4))
      check('denied: no refusal wrote, created or deleted a file', pristine(cwd))
    }
    {
      const fixture = variant(
        ['src/shapes.rs', 'pub const SIDES: u32 = 4;\n', 'pub const SIDES: u32 = 4;\n\npub fn shown(value: &dyn std::fmt::Display) -> String {\n    format!("[{value}]")\n}\n\nimpl Square {\n    fn half(&self) -> f64 {\n        self.side.0 / 2.0\n    }\n}\n\npub fn halved(s: &Square) -> f64 {\n    s.half()\n}\n'],
        ['src/report.rs', 'use crate::shapes::{perimeter, Square};\n', 'use crate::shapes::{perimeter, Square};\nuse std::fmt;\n'],
        ['src/report.rs', '    s.measure() * f64::from(crate::shapes::SIDES)\n}\n', '    s.measure() * f64::from(crate::shapes::SIDES)\n}\n\npub fn framed(value: &dyn fmt::Display) -> String {\n    format!("<{value}>")\n}\n\npub fn boxed(value: &dyn std::fmt::Display) -> String {\n    format!("({value})")\n}\n'],
        ['src/lib.rs', 'pub fn per_unit() -> f64 {\n    report::per_unit()\n}\n', 'pub fn per_unit() -> f64 {\n    report::per_unit()\n}\n\npub fn labels() -> (String, String, String, f64) {\n    (\n        shapes::shown(&1),\n        report::framed(&2),\n        report::boxed(&3),\n        shapes::halved(&shapes::unit_square()),\n    )\n}\n'],
      )
      const { cwd, result } = await scenario('display', [
        load,
        move('src/shapes.rs', 'pub fn (shown)', 'src/report.rs'),
        move('src/shapes.rs', 'pub fn (shown)', 'src/report.rs', true),
        move('src/report.rs', 'pub fn (boxed)', 'src/units.rs'),
        move('src/report.rs', 'pub fn (boxed)', 'src/units.rs', true),
        move('src/shapes.rs', 'pub fn (halved)', 'src/report.rs', true),
      ], { fixture })
      const report = readFileSync(join(cwd, 'src/report.rs'), 'utf8')
      const units = readFileSync(join(cwd, 'src/units.rs'), 'utf8')
      check('display: std::fmt::Display moves into a module that imports std::fmt, with no conflict and no new import', result(3).includes('Applied') && report.includes('\npub fn shown(value: &dyn std::fmt::Display) -> String {\n    format!("[{value}]")\n}\n') && report.startsWith('use crate::shapes::Kind::*;\nuse crate::shapes::Measured;\nuse crate::shapes::{perimeter, Square};\nuse std::fmt;\n\n#[cfg(test)]'), `${result(2)} | ${report}`)
      check('display: leaving a module that imports std::fmt, it takes no import its full path does not use', result(5).includes('Applied') && units.includes('\npub fn boxed(value: &dyn std::fmt::Display) -> String {\n    format!("({value})")\n}\n') && !units.includes('use std'), `${result(4)} | ${units}`)
      check('display: a private method of a type it uses refuses the move by name', result(6).startsWith('Move failed: ') && /halved uses Square::half, which crate::report cannot see/.test(result(6)), result(6))
      builds('display', cwd)
    }
    {
      const fixture = variant(
        ['src/lib.rs', 'pub use shapes::area;\n', 'pub use shapes::area;\n\npub use shapes::*;\n'],
        ['src/fences.rs', 'use crate::legacy::*;\n', 'pub(crate) use crate::legacy::*;\n'],
      )
      const { cwd, result } = await scenario('glob', [load, move('src/shapes.rs', 'pub fn (kind_of)', 'src/units.rs'), move('src/shapes.rs', 'pub fn (kind_of)', 'src/units.rs', true), move('src/legacy.rs', 'pub fn (use_it)', 'src/units.rs', true)], { fixture })
      const shapes = readFileSync(join(cwd, 'src/shapes.rs'), 'utf8')
      check('glob: an item a pub glob re-exports keeps that public path through a re-export, shown in the preview', result(3).includes('Applied') && result(2).includes('pub use crate::units::kind_of;') && shapes.includes('\npub use crate::units::kind_of;\n') && !shapes.includes('fn kind_of'), `${result(2)} | ${shapes}`)
      check('glob: an item a pub(crate) glob re-exports is refused, naming the glob', result(4).startsWith('Move failed: src/fences.rs:1 re-exports crate::legacy with a glob, so a path through it would lose use_it') && readFileSync(join(cwd, 'src/legacy.rs'), 'utf8') === fixture['src/legacy.rs'], result(4))
      builds('glob', cwd)
      outside('glob', cwd, 'assert_eq!(geometry::kind_of(&geometry::Square::new(2.0)), geometry::Kind::Large);')
    }
    {
      const previewed: boolean[] = []
      const { cwd, result } = await scenario('sibling', [load, move('src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/report.rs'), watched(previewed, move('src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/report.rs', true))])
      const report = readFileSync(join(cwd, 'src/report.rs'), 'utf8')
      const shapes = readFileSync(join(cwd, 'src/shapes.rs'), 'utf8')
      check('sibling: the preview writes nothing and names a plan for both modules', /Preview only \(nothing written\)\. plan: lsp-/.test(result(2)) && result(2).includes('src/report.rs') && result(2).includes('src/shapes.rs') && previewed[0] === true, result(2))
      check('sibling: the plan applies across both files with clean diagnostics', /Applied \d+ edit\(s\) across 2 file\(s\)/.test(result(3)) && result(3).includes('Post-apply diagnostics: 0 error(s)'), result(3))
      check('sibling: the item lands in report.rs with its visibility, and its list import is narrowed', report.includes('\npub(crate) fn perimeter(s: &Square) -> f64 {\n    4.0 * s.side.0\n}\n\n#[cfg(test)]') && report.startsWith('use crate::shapes::Kind::*;\nuse crate::shapes::Measured;\n\n#[cfg(test)]\nuse crate::shapes::area;\n\nuse crate::shapes::Square;\n\npub fn describe'), report)
      check('sibling: shapes.rs imports it once, and its glob-using tests need nothing new', !shapes.includes('fn perimeter(') && shapes.split('use crate::report::perimeter;').length === 2 && shapes.includes('write!(out, "{} {} {}", s.label(), perimeter(s), area(s))') && shapes.includes('assert_eq!(perimeter(&Square::new(1.0)), 4.0);'), shapes)
      check('sibling: a $crate path to it in a macro_rules! body follows it', report.includes('macro_rules! per {\n    ($square:expr) => {\n        $crate::report::perimeter($square)\n    };\n}') && report.includes('per!(&crate::shapes::unit_square())'), report)
      check('sibling: the unrelated perimeter function, field and locals are untouched', untouched(cwd, 'src/legacy.rs', 'src/fences.rs', 'src/units.rs', 'src/lib.rs'))
      builds('sibling', cwd)
    }
    {
      const { cwd, result } = await scenario('nested', [load, move('src/shapes.rs', 'pub struct (Square)', 'src/nested/deep.rs'), move('src/shapes.rs', 'pub struct (Square)', 'src/nested/deep.rs', true)])
      const deep = readFileSync(join(cwd, 'src/nested/deep.rs'), 'utf8')
      const report = readFileSync(join(cwd, 'src/report.rs'), 'utf8')
      check('nested: a struct moves with its documentation and derive into another module', result(3).includes('Applied') && deep.includes('/// A square with one side length.\n#[derive(Debug, Clone, PartialEq)]\npub struct Square {\n    pub side: Meters,\n    pub(crate) label: String,\n}') && deep.startsWith('use crate::units::Meters;\n\npub fn depth()'), deep)
      check('nested: every user imports it from its new path', report.includes('use crate::shapes::perimeter;') && report.includes('use crate::nested::deep::Square;') && readFileSync(join(cwd, 'src/shapes.rs'), 'utf8').includes('use crate::nested::deep::Square;'), report)
      builds('nested', cwd)
    }
    {
      const { cwd, result } = await scenario('scoped', [load, move('src/shapes.rs', 'pub.super. fn (unit_square)', 'src/report.rs'), move('src/shapes.rs', 'pub.super. fn (unit_square)', 'src/report.rs', true)])
      const report = readFileSync(join(cwd, 'src/report.rs'), 'utf8')
      const lib = readFileSync(join(cwd, 'src/lib.rs'), 'utf8')
      check('scoped: pub(super) keeps its meaning between siblings, and qualified callers follow it', result(3).includes('Applied') && report.includes('\npub(super) fn unit_square() -> Square {') && lib.split('crate::report::unit_square()').length === 5 && !lib.includes('shapes::unit_square'), `${report} | ${lib}`)
      builds('scoped', cwd)
    }
    {
      const { cwd, result } = await scenario('root', [load, move('src/lib.rs', 'pub fn (summary)', 'src/units.rs'), move('src/lib.rs', 'pub fn (summary)', 'src/units.rs', true)])
      const units = readFileSync(join(cwd, 'src/units.rs'), 'utf8')
      check('root: a public item leaves the crate root for a public module', result(3).includes('Applied') && units.includes('\npub fn summary() -> String {\n    report::describe(&shapes::unit_square())\n}\n') && units.startsWith('use crate::report;\n\nuse crate::shapes;\n\n') && !readFileSync(join(cwd, 'src/lib.rs'), 'utf8').includes('fn summary'), units)
      check('root: the integration test in another crate follows it by the crate name', readFileSync(join(cwd, 'tests/outside.rs'), 'utf8').includes('assert_eq!(geometry::units::summary(), "square 4 1");'))
      check('root: its old public path stays as a re-export, shown in the preview', result(2).includes('pub use crate::units::summary;') && readFileSync(join(cwd, 'src/lib.rs'), 'utf8').includes('\npub use shapes::area;\n\npub use crate::units::summary;\n\npub fn extras()'), `${result(2)} | ${readFileSync(join(cwd, 'src/lib.rs'), 'utf8')}`)
      builds('root', cwd)
      outside('root', cwd, 'assert_eq!(geometry::summary(), "square 4 1");')
    }
    {
      const { cwd, result } = await scenario('enum', [load, move('src/shapes.rs', 'pub enum (Kind)', 'src/units.rs'), move('src/shapes.rs', 'pub enum (Kind)', 'src/units.rs', true)])
      const report = readFileSync(join(cwd, 'src/report.rs'), 'utf8')
      check('enum: a glob import of its variants follows the enum', result(3).includes('Applied') && !report.includes('use crate::shapes::Kind::*;') && report.includes('use crate::units::Kind::*;') && readFileSync(join(cwd, 'src/units.rs'), 'utf8').includes('pub enum Kind {'), report)
      builds('enum', cwd)
    }
    {
      const { cwd, result } = await scenario('child', [load, move('src/shapes.rs', 'pub fn (area)', 'src/shapes/measure.rs'), move('src/shapes.rs', 'pub fn (area)', 'src/shapes/measure.rs', true)])
      const report = readFileSync(join(cwd, 'src/report.rs'), 'utf8')
      check('child: a new child module is still created and declared', result(3).includes('src/shapes/measure.rs (1, created)') && readFileSync(join(cwd, 'src/shapes/measure.rs'), 'utf8') === 'use crate::shapes::Square;\n\npub fn area(s: &Square) -> f64 {\n    s.side.0 * s.side.0\n}\n' && readFileSync(join(cwd, 'src/shapes.rs'), 'utf8').includes('\npub mod measure;\n'), result(3))
      check('child: a re-export, a test-only import and qualified calls follow it', readFileSync(join(cwd, 'src/lib.rs'), 'utf8').includes('\npub use crate::shapes::measure::area;\n') && report.includes('#[cfg(test)]\nuse crate::shapes::measure::area;\n') && report.includes('let area = crate::shapes::measure::area(s);'), report)
      builds('child', cwd)
    }
    {
      const refusals: Array<[string, string, string, RegExp]> = [
        ['src/shapes.rs', 'pub fn (doubled)', 'src/report.rs', /doubled uses scaled, which crate::report cannot see/],
        ['src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/legacy.rs', /src\/legacy\.rs already binds perimeter/],
        ['src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/fences.rs', /src\/fences\.rs already binds perimeter/],
        ['src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/orphan.rs', /src\/orphan\.rs is not a module of the crate/],
        ['src/shapes.rs', 'pub.crate. fn (perimeter)', 'tests/outside.rs', /tests\/outside\.rs is not a module of the crate/],
        ['src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/nowhere/new.rs', /src\/nowhere\/new\.rs does not exist/],
        ['src/lib.rs', 'pub fn (summary)', 'src/report.rs', /summary is reachable from places that cannot reach crate::report/],
        ['src/shapes.rs', 'pub fn (tag_text)', 'src/units.rs', /tag_text uses Tag\.0, which crate::units cannot see/],
        ['src/shapes.rs', 'pub fn (tag)', 'src/units.rs', /tag uses Tag\.0, which crate::units cannot see/],
      ]
      const { cwd, result } = await scenario('refused', [load, ...refusals.map(([file, pattern, target]): Step => (previous, home) => ({ name: 'LspMoveSymbol', input: { filePath: join(home, file), ...at(home, file, pattern), targetPath: join(home, target), apply: true } }))])
      refusals.forEach(([, pattern, target, reason], i) => check(`refused: ${pattern} to ${target} is refused with its reason`, result(i + 2).startsWith('Move failed: ') && reason.test(result(i + 2)), result(i + 2)))
      check('refused: no refusal wrote, created or deleted a file', pristine(cwd))
    }
    {
      const stale: Step = (previous, cwd) => {
        appendFileSync(join(cwd, 'src/units.rs'), '\npub fn one() -> f64 {\n    1.0\n}\n')
        return move('src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/units.rs', true)(previous, cwd)
      }
      const { cwd, result } = await scenario('stale', [load, move('src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/units.rs'), stale, move('src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/units.rs'), move('src/shapes.rs', 'pub.crate. fn (perimeter)', 'src/units.rs', true)])
      const units = readFileSync(join(cwd, 'src/units.rs'), 'utf8')
      check('stale: a plan made before the target changed is refused and writes nothing', result(3).includes(`Apply refused: plan ${planOf(result(2))} no longer matches`) && result(3).includes('Nothing was written'), result(3))
      check('stale: a fresh preview gives a new plan that applies', planOf(result(4)) !== planOf(result(2)) && result(5).includes('Applied') && units.includes('pub fn one() -> f64') && units.includes('    let perimeter = x + 1.0;\n    perimeter * 2.0') && units.includes('pub(crate) fn perimeter(s: &Square) -> f64'), `${result(4)} | ${result(5)}`)
      builds('stale', cwd)
    }
    {
      const fixture = {
        'Cargo.toml': FILES['Cargo.toml']!,
        'src/lib.rs': `mod family;
mod store;
mod local;
pub mod report;
pub use family::*;
pub use store::codes as aliases;
pub use local::view;

pub fn rate() -> i32 { 11 }
mod original { pub fn price() -> i32 { 7 } }
mod api { pub use crate::original::*; }
mod different { pub fn price() -> i32 { 11 } }
`,
        'src/family.rs': `pub mod shapes;
fn hidden() -> i32 { 8 }
pub mod inner { pub(super) fn limited() -> i32 { 1 } }
pub(crate) struct Token { id: i32 }
pub(crate) fn token() -> Token { Token { id: 1 } }
pub(crate) fn rate() -> i32 { 7 }
`,
        'src/family/shapes.rs': `use crate::api::*;

pub struct Tag { key: i32 }
impl Tag { fn secret(&self) -> i32 { self.key } }

pub fn method(s: &Tag) -> String { format!("{}", s.secret()) }
pub fn field(s: &Tag) -> String { format!("{}", s.key) }
pub fn parent() -> i32 { super::hidden() }
pub fn nested() -> i32 { super::inner::limited() }
pub fn foreign() -> i32 { super::token().id }
pub fn quote() -> i32 { return super::rate(); }
pub fn charge() -> i32 { price() }
pub fn retained() -> i32 { price() }
`,
        'src/report.rs': `use crate::different::*;

pub fn current() -> i32 { price() }
`,
        'src/store.rs': 'pub mod codes;\n\npub(crate) fn original_number() -> i32 { 7 }\n',
        'src/store/codes.rs': 'use super::original_number;\n\npub fn number() -> i32 { original_number() }\n',
        'src/local.rs': 'pub mod view;\n\npub fn local() -> i32 { 7 }\n',
        'src/local/view.rs': 'pub use super::*;\n',
      }
      const shapes = 'src/family/shapes.rs'
      const target = 'src/report.rs'
      const privateUses = [
        ['method', 'Tag::secret'],
        ['field', 'Tag.key'],
        ['parent', 'crate::family::hidden'],
        ['nested', 'crate::family::inner::limited'],
        ['foreign', 'Token.id'],
      ] as const
      const moves = [[shapes, 'quote'], [shapes, 'charge'], ['src/store/codes.rs', 'number'], ['src/local.rs', 'local']] as const
      const consumer = (cwd: string, phase: string) => {
        const dir = join(dirname(cwd), 'consumer')
        mkdirSync(join(dir, 'src'), { recursive: true })
        writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname="consumer"\nversion="0.1.0"\nedition="2021"\n[dependencies]\ngeometry={path="../project"}\n')
        writeFileSync(join(dir, 'src/lib.rs'), `#[test]
fn original_paths() {
    assert_eq!(geometry::shapes::quote(), 7);
    assert_eq!(geometry::shapes::charge(), 7);
    assert_eq!(geometry::shapes::retained(), 7);
    assert_eq!(geometry::report::current(), 11);
    assert_eq!(geometry::aliases::number(), 7);
    assert_eq!(geometry::view::local(), 7);
}
`)
        const tested = cargo(dir, 'test', '--offline', '--target-dir', join(dir, 'target'))
        check(`routes: a separate consumer keeps the same public paths and results ${phase} the moves`, tested.status === 0 && /test result: ok\. 1 passed/.test(tested.stdout), (tested.stderr + tested.stdout).slice(-1100))
      }
      const { cwd, result } = await scenario('routes', [
        (previous, home) => { consumer(home, 'before'); return load(previous, home) },
        ...privateUses.map(([name]) => move(shapes, `fn (${name})`, target, true)),
        ...moves.flatMap(([file, name], index): Step[] => [
          (previous, home) => {
            if (index === 0) check('routes: visibility refusals left the source, target and callers intact', pristine(home, fixture))
            return move(file, `fn (${name})`, target)(previous, home)
          },
          move(file, `fn (${name})`, target, true),
        ]),
      ], { fixture })
      privateUses.forEach(([, name], index) => {
        const answer = result(index + 2)
        check(`routes: the move names inaccessible ${name} before writing`, answer.startsWith('Move failed: ') && answer.includes(name) && answer.includes('cannot see'), answer)
      })
      moves.forEach(([, name], index) => {
        const step = 2 + privateUses.length + index * 2
        const preview = result(step)
        const applied = result(step + 1)
        check(`routes: ${name} moves and its public re-export was in the preview`, preview.includes(`pub use crate::report::${name};`) && applied.includes('Applied'), preview + '\n' + applied)
      })
      consumer(cwd, 'after')
    }
    {
      const { cwd, result } = await scenario('rollback', [load, move('src/shapes.rs', 'pub enum (Kind)', 'src/units.rs'), move('src/shapes.rs', 'pub enum (Kind)', 'src/units.rs', true)], { env: { MERCURY_FAULT_INJECT: 'changeset-before-rename@units.rs:throw' } })
      const order = [...result(2).matchAll(/^(src\/\S+\.rs) — /gm)].map(match => match[1])
      check('rollback: the preview plans report.rs and shapes.rs before units.rs', order.join() === 'src/report.rs,src/shapes.rs,src/units.rs', result(2))
      check('rollback: a failure at the last rename restores the earlier files and writes nothing', result(3).includes('Apply FAILED: injected fault at changeset-before-rename') && result(3).includes('original contents were restored') && pristine(cwd), result(3))
    }
  }
} finally {
  server.closeAllConnections()
  await new Promise<void>(done => server.close(() => done()))
  removeScratch(scratch)
}
console.log(`prove-slow-rust-move-into-module: ${checks - failures}/${checks} passed`)
process.exit(failures === 0 ? 0 : 1)
