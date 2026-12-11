import { execFile } from 'child_process'
import { readFileSync, unwatchFile, watchFile, type StatsListener } from 'node:fs'
import { join } from 'node:path'
import { useState } from 'react'
import { useLoad } from '../effects/effects.js'
import { useFocusedWorkspaceCwd } from './useFocusedWorkspaceCwd.js'
import { gitArgs } from '../../platform/git/spawnArgs.js'
import { resolveGitDir } from '../../platform/git/gitFilesystem.js'
import { passedOver } from '../../platform/errors/passedOver.js'

type WorkspaceBranchV1 = { cwd: string; folder: string; branch: string | null }

const HEAD_POLL_MS = 1000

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
    let head: string | null = null
    const moved: StatsListener = (curr, prev) => {
      if (curr.mtimeMs !== prev.mtimeMs || curr.ino !== prev.ino) read()
    }
    void resolveGitDir(cwd).then(gitDir => {
      if (signal.aborted || gitDir === null) return
      head = join(gitDir, 'HEAD')
      watchFile(head, { interval: HEAD_POLL_MS, persistent: false }, moved)
    })
    return () => {
      if (head !== null) unwatchFile(head, moved)
    }
  }, [cwd])
  return { cwd, folder: workspaceFolderOf(cwd), branch }
}
