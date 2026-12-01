
export function getExitWorktreeToolPrompt(): string {
  return `Exits the worktree this session created and restores its original cwd on the user's explicit ask (worktrees from by-hand git or earlier sessions are untouched; no-op if none active). keep leaves directory, branch and any attached tmux session (returning its name); remove deletes directory and branch and kills that tmux session; merge folds the worktree's commits and uncommitted changes onto the branch the session entered from: captured on mercury/lane/<name>, merged away from that checkout, checked with fold.verifyCmd, landed only when it passes (then the worktree is removed), otherwise nothing moves, the session stays in the worktree and the result's verdict says why and what to do next. Clears cwd-dependent caches.`
}

