#!/usr/bin/env bun

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { readdirSync, readFileSync } from 'node:fs'
import { checker } from '../engine-durability/harness.ts'
import { declaredToolchain } from '../gate/ledger.ts'

const t = checker()

t.section('declaredToolchain(HEAD) names the real pins')
{
  const tc = declaredToolchain('HEAD')

  const nodePin = readFileSync('.node-version', 'utf8').trim()
  const workflows = readdirSync('.github/workflows').filter(name => /\.ya?ml$/.test(name)).map(name => `.github/workflows/${name}`)
  const pins = workflows.flatMap(file =>
    readFileSync(file, 'utf8')
      .split('\n')
      .filter(l => /^\s*bun-version:\s*\S+/.test(l))
      .map(l => `${l.replace(/^\s*bun-version:\s*/, '').trim()} ${file}`),
  )
  const image = /oven\/bun:([^@\s]+)/.exec(readFileSync('Dockerfile', 'utf8'))?.[1]
  if (image !== undefined) pins.push(`${image} Dockerfile`)
  const bunLines = pins.filter(pin => pin.endsWith('gate.yml')).map(pin => pin.split(' ')[0]!)

  t.check('gate.yml declares at least one bun-version pin', bunLines.length > 0, `${bunLines.length} found`)
  const uniquePins = [...new Set(pins.map(pin => pin.split(' ')[0]!))]
  t.check('every setup-bun step of every workflow and the Dockerfile builder pin the SAME bun', uniquePins.length === 1, `${pins.join(', ')} — set one bun version in .github/workflows/*.yml and the oven/bun image of Dockerfile`)

  t.check('node is resolved (not unknown)', tc.node !== 'unknown', tc.node)
  t.check('node matches .node-version', tc.node === nodePin, `${tc.node} vs ${nodePin}`)
  t.check('bun is resolved (not unknown)', tc.bun !== 'unknown', tc.bun)
  t.check('bun matches the setup-bun pin', tc.bun === uniquePins[0], `${tc.bun} vs ${uniquePins[0]}`)
}

t.finish('prove-gate-toolchain-pin')
