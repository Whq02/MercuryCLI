import type { runLaunch } from './runLaunch.js'

export async function launchRun(args: Parameters<typeof runLaunch>[0]): Promise<void> {
  const launch = await import('./runLaunch.js')
  await launch.runLaunch(args)
}
