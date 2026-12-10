import assert from 'node:assert/strict'
import ts from 'typescript'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const blocksOf = (path: string) => [...readFileSync(path, 'utf8').matchAll(/```(ts|python)\n([\s\S]*?)```/g)].map(m => ({ lang: m[1]!, code: m[2]! }))
const boundsRetries = (code: string) => /maxTime: '2s'|max_time='2s'/.test(code)
for (const dir of ['sdk', 'sdk-py']) {
  const path = join(root, dir, 'README.md')
  assert(blocksOf(path).some(block => boundsRetries(block.code) && /['"]retry['"]/.test(block.code)), `${dir}/README.md needs a bounded run example that shows retry rows`)
  assert(blocksOf(path).some(block => /MercuryOutcomeError/.test(block.code) && /error\.outcome/.test(block.code)), `${dir}/README.md needs an example that handles a non-completed outcome and retains its guidance`)
}
const readme = readFileSync(join(root, 'sdk/README.md'), 'utf8')
for (const file of ['client.ts', 'runner.ts']) {
  const source = ts.createSourceFile(file, readFileSync(join(root, 'sdk/src', file), 'utf8'), ts.ScriptTarget.Latest, true)
  for (const statement of source.statements) if (ts.isClassDeclaration(statement)) {
    for (const member of statement.members) if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name)) {
      assert(new RegExp(`\\b${member.name.text}\\s*\\(`).test(readme), `${statement.name?.text}.${member.name.text} needs a README example`)
    }
  }
}
const pythonMethods = spawnSync(PYTHON, ['-c', `import ast, pathlib, re, sys
root = pathlib.Path(sys.argv[1])
doc = (root / 'sdk-py/README.md').read_text()
for name in ('client.py', 'runner.py', 'sync.py'):
    tree = ast.parse((root / 'sdk-py/src/mercury_cli_sdk' / name).read_text())
    for cls in tree.body:
        if not isinstance(cls, ast.ClassDef): continue
        for method in cls.body:
            if not isinstance(method, (ast.FunctionDef, ast.AsyncFunctionDef)) or method.name.startswith('_'): continue
            if any(isinstance(d, ast.Name) and d.id == 'property' for d in method.decorator_list): continue
            assert re.search(r'\\b' + method.name + r'\\s*\\(', doc), cls.name + '.' + method.name + ' needs a README example'
`, root], { cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } })
assert.equal(pythonMethods.status, 0, pythonMethods.stdout + pythonMethods.stderr)
console.log('PASS both READMEs carry a bounded-retry example and an outcome-error example, and name every public method of the run and session classes in both languages')
