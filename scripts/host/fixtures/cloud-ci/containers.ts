import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildImage, detectRuntime, launchCommand } from '../../../../src/models/hosting/compute/runtime.js'

export function exerciseContainers(image: string): void {
  const dir = mkdtempSync(join(tmpdir(), 'ci-docker-')), repo = join(dir, 'repo with spaces')
  const id = 'run-' + randomUUID(), tag = 'mercury-ci:' + id
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim()
  const shell = (script: string) => execFileSync('sh', ['-ec', script], { cwd: repo, encoding: 'utf8', env: { ...process.env, cache: join(dir, 'cache'), home: join(dir, 'home') } }).trim()
  mkdirSync(repo); mkdirSync(join(dir, 'cache')); mkdirSync(join(dir, 'home'))
  try {
    docker('image', 'inspect', image)
    assert.equal(shell(detectRuntime(repo)), 'image')
    writeFileSync(join(repo, 'Dockerfile'), `FROM ${image}\nENV CI_RECIPE=selected\n`)
    writeFileSync(join(repo, 'input'), 'tracked')
    assert.equal(shell(detectRuntime(repo)), 'dockerfile')
    shell(buildImage(repo, id, tag))
    const cmd = ['sh', '-ec', `test "$CI_RECIPE" = selected; test "$(cat input)" = tracked; test "$CI_SHARD_TOTAL" = 2; test "$1" = "odd '$' value"; if test "$CI_SHARD_INDEX" = 0; then echo installed > "$XDG_CACHE_HOME/marker"; else grep -Fxq installed "$XDG_CACHE_HOME/marker"; fi; echo Linux:$(uname -s)`, 'sh', "odd '$' value"]
    for (const shard of [0, 1]) assert.match(shell(launchCommand('dockerfile', id, shard, 2, tag, cmd)), /Linux:Linux/)
    mkdirSync(join(repo, '.devcontainer')); writeFileSync(join(repo, '.devcontainer/devcontainer.json'), JSON.stringify({ image: tag, workspaceFolder: '/workspaces/${localWorkspaceFolderBasename}' }))
    const cli = spawnSync('devcontainer', ['--version'], { encoding: 'utf8' })
    if ((cli.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') console.log('[SKIP] devcontainer leg: devcontainer CLI is not installed')
    else { assert.equal(cli.status, 0, cli.stderr); assert.equal(shell(detectRuntime(repo)), 'devcontainer'); assert.match(shell(launchCommand('devcontainer', id, 0, 2, tag, cmd)), /Linux:Linux/) }
    assert.equal(shell(detectRuntime(repo, image)), 'image')
    assert.match(shell(launchCommand('image', id, 1, 2, image, ['sh', '-ec', 'test -z "${CI_RECIPE-}"; grep -Fx installed "$XDG_CACHE_HOME/marker"'])), /installed/)
    console.log('Real Dockerfile build, explicit image override, preserved argv and cache across containers: PASS')
  } finally {
    try {
      const containers = docker('ps', '-aq', '--filter', 'label=mercury.runner=' + id).split(/\s+/).filter(Boolean)
      if (containers.length) docker('rm', '-f', ...containers)
      const images = docker('image', 'ls', '-q', '--filter', 'label=mercury.runner=' + id).split(/\s+/).filter(Boolean)
      if (images.length) docker('image', 'rm', ...new Set(images))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}
