export const CLOUD_WORDS = {
  description: 'Run this project’s CI or an agent on a machine you rent or own',
  opening: 'Cloud runners',
  hint: '↑↓ choose · ↵ continue · esc or click outside closes',
  reading: 'Reading machines and runners…',
  search: 'type to search a row, a machine or a runner',
  searching: 'search a row, a machine or a runner',
  refresh: 'read the runners again',
  keyGoes: 'Checked with a request that rents nothing, then saved where /llmhost keeps vendor keys. It never enters the conversation.',
  noChat: 'A grant belongs to a session, and no chat is open. Send a first message, then open /cloud again.',
  notARepo: 'This session’s folder is not in a git repository, and a runner is sent a commit. Open /cloud from a session in the repository.',
  noGrant: 'This session has no cloud CI grant, so nothing was started. The operator opens /cloud and chooses the CI row; then run mercury cloud ci again.',
  notThisSession: 'This cloud CI grant is another Mercury session’s, so nothing was started. The operator opens /cloud in this session and chooses the CI row.',
  hostUnknown: 'This Mercury window does not know which daemon hosts this session, so nothing was started. The operator opens /cloud in this session and chooses the CI row again.',
  hostGone: 'The daemon that answered is not the one that hosts this session, or that daemon has ended, so nothing was started and this session’s CI grant is void. The operator opens /cloud and chooses the CI row again.',
  offForGrant: 'Cloud runners are off, so nothing was started. The operator turns them on in /cloud, under MODE.',
  profileGone: 'The project’s CI profile, .mercury/cloud-ci.json, is gone, so nothing was started. The operator chooses the CI row in /cloud to make it again.',
  profileChanged: '.mercury/cloud-ci.json changed after the operator granted this session, so nothing was started. The operator reads it and chooses the CI row in /cloud again.',
  profileFix: 'Nothing was started. Once the file is right, the operator chooses the CI row in /cloud again.',
  screenLeft: 'The Mercury window that held this session’s grant closed, so its run was stopped. The operator opens /cloud and chooses the CI row again.',
  grantUsed: (runs: number): string => `This session’s CI grant is used up: ${runs === 1 ? 'its one run was started' : `all ${runs} of its runs were started`}. The operator chooses the CI row in /cloud to grant more.`,
  vastDearer: (now: number, ceiling: number): string => `The Vast.ai machine is $${now.toFixed(2)}/hr now, above the $${ceiling.toFixed(2)}/hr the operator granted, so nothing was rented. The operator chooses the CI row in /cloud to grant at today’s price, or try again later.`,
  stopped: (vendor?: unknown): string => vendor === 'vast'
    ? 'The operator stopped this run. The Vast.ai machine was destroyed.'
    : vendor === 'modal'
      ? 'The operator stopped this run. The Modal sandbox was ended.'
      : 'The operator stopped this run.',
  started: (runner: string, target: string, left: number): string => `CI started on ${target} · runner ${runner} · ${left} more ${left === 1 ? 'run' : 'runs'} granted`,
  inside: (why: string): string => `This Mercury was started inside another Mercury session (${why}), so it cannot give a yes of yours. Open /cloud in a Mercury you started from your own terminal.`,
  ready: (target: string, runs: number): string => `The operator set up cloud CI for this session in /cloud: ${target}, ${runs} ${runs === 1 ? 'run' : 'runs'}. Reply with one line saying CI is ready and how to ask for a run; start nothing now.`,
  agentStarted: (runner: string, target: string): string => `The operator started a cloud agent from /cloud: runner ${runner} on ${target}. Its lines are in mercury cloud logs ${runner}; its commits arrive as refs/mercury/cloud/${runner}/head, which you never merge. Reply with one line saying it is running.`,
  agentEnded: (runner: string, last: string): string => `The cloud agent ${runner} the operator started from /cloud has ended: ${last}. mercury cloud logs ${runner} has its lines. Reply with one line.`,
  agentRuns: (runner: string, target: string): string => `The agent is running on ${target} · runner ${runner} · follow or stop it under RUNNERS · quitting this Mercury stops it`,
} as const
