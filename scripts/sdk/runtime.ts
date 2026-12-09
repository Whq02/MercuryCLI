import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PYTHON3, python3AtFloor } from '../lib/python3.ts'

const ROOT = join(import.meta.dir, '..', '..')
export const SDK_PYTHON_FLOOR = /^requires-python = ">=([\d.]+)"$/m.exec(readFileSync(join(ROOT, 'sdk-py', 'pyproject.toml'), 'utf8'))![1]!

export const BUN = process.execPath

export const PYTHON = python3AtFloor(ROOT, SDK_PYTHON_FLOOR) ?? PYTHON3
