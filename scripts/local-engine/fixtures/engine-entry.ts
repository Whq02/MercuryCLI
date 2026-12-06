#!/usr/bin/env bun
import { ENGINE_FLAG } from '../../../src/models/local-engine/server/identity.ts'
import { runLocalEngine } from '../../../src/models/local-engine/server/main.ts'

const ramBytes = Number(process.env.FAKE_ENGINE_RAM_BYTES)
if (!(ramBytes > 0)) {
  process.stderr.write('the fixture\'s engine entry starts nothing without FAKE_ENGINE_RAM_BYTES, the memory of the machine it stands on\n')
  process.exit(2)
}
const args = process.argv.slice(2)
const code = await runLocalEngine(args[0] === ENGINE_FLAG ? args.slice(1) : args, { ramBytes })
if (code !== 0) process.exitCode = code
