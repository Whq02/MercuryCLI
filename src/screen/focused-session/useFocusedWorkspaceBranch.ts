import { execFile } from 'child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useState } from 'react'
import { useLoad } from '../effects/effects.js'
import { useFocusedWorkspaceCwd } from './useFocusedWorkspaceCwd.js'
import { gitArgs } from '../../platform/git/spawnArgs.js'
import { subscribeGitHead } from '../../platform/git/gitFilesystem.js'
import { passedOver } from '../../platform/errors/passedOver.js'

type WorkspaceBranchV1 = { cwd: string; folder: string; branch: string | null }

function workspaceFolderOf(cwd: string): string {
  return cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd
}

function readBranchSync(cwd: string): string | null {
  try {
    const head = readFileSync(join(cwd, '.git', 'HEAD'), 'utf8').trim()
    const m = /^ref:\s*refs\/heads\/(.+)$/.exec(head)
    return m && m[1] ? m[1] : null
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function useFocusedWorkspaceBranch(): WorkspaceBranchV1 {
  const cwd = useFocusedWorkspaceCwd()
  const [branch, setBranch] = useState<string | null>(() => readBranchSync(cwd))
  useLoad(signal => {
    const read = (): void => {
      execFile('git', gitArgs(['rev-parse', '--abbrev-ref', 'HEAD'], cwd), { windowsHide: true, cwd, timeout: 500 }, (err, stdout) => {
        if (signal.aborted || err) return
        const b = stdout.trim()
        setBranch(b && b !== 'HEAD' ? b : null)
      })
    }
    setBranch(readBranchSync(cwd))
    read()
    return subscribeGitHead(cwd, read)
  }, [cwd])
  return { cwd, folder: workspaceFolderOf(cwd), branch }
}
