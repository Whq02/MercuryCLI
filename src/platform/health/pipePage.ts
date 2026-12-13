import type { WindowsScriptPolicy } from '../update-channel/installLayout.js'

export const PIPE_PAGE_LINE = '$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new()'

export interface PipePageRow {
  evidence: string
  fix: string
}

export function pipePageDue(platform: string, page: number | null, console: boolean): page is number {
  return platform === 'win32' && console && page !== null && page !== 65001
}

const REFUSED: Record<string, [string, string]> = {
  Restricted: ['runs no profile', 'run no profile'],
  AllSigned: ['runs no unsigned profile', 'run no unsigned profile'],
}

export function pipePageRow(page: number, policies: readonly WindowsScriptPolicy[]): PipePageRow {
  const evidence = `this console was on code page ${page}, not UTF-8 (65001), when Mercury started, and through a pipe in PowerShell both ways go wrong past ASCII: Windows PowerShell 5.1 and PowerShell 7 read what Mercury writes as page ${page}, and Windows PowerShell 5.1 sends text piped into Mercury with each such character as a question mark`
  const running = policies.filter(policy => REFUSED[policy.effective] === undefined).map(policy => policy.shell)
  const refusing = [...new Set(policies.map(policy => policy.effective))].flatMap(effective => {
    const verbs = REFUSED[effective]
    const shells = policies.filter(policy => policy.effective === effective).map(policy => policy.shell)
    if (verbs === undefined) return []
    return [shells.length === 1 ? `${shells[0]}'s script policy is ${effective}, so it ${verbs[0]}` : `The script policy of ${shells.join(' and ')} is ${effective}, so they ${verbs[1]}`]
  })
  if (refusing.length === 0 && running.length > 0) {
    return { evidence, fix: `Put this line in your PowerShell profile (the file $PROFILE names), then open a new window: ${PIPE_PAGE_LINE}` }
  }
  if (refusing.length > 0 && running.length === 0) {
    return { evidence, fix: `${refusing.join('; ')}: type this line in the window, and it holds for that window: ${PIPE_PAGE_LINE}` }
  }
  if (refusing.length === 0) {
    return { evidence, fix: `Type this line in the PowerShell window, and it holds for that window: ${PIPE_PAGE_LINE}` }
  }
  return {
    evidence,
    fix: `In ${running.join(' and ')}, put this line in your profile (the file $PROFILE names), then open a new window. ${refusing.join('; ')}: there, type the line in the window, and it holds for that window. The line: ${PIPE_PAGE_LINE}`,
  }
}
