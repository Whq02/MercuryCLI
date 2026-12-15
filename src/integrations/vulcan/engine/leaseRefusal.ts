import { projectLeaseHolder, projectLeaseRefusal, type LeaseHolder } from '../../../crew/leases/door.js'
import { isEngineInternalPath, type EngineTreeFacts } from './frozenTree.js'

type TreeFacts = Pick<EngineTreeFacts, 'baseBlobs' | 'overlay'>

function selectedBlobs(facts: TreeFacts): Map<string, string> {
  const selected = new Map(facts.baseBlobs)
  for (const [file, blob] of facts.overlay) {
    if (blob === null) selected.delete(file)
    else selected.set(file, blob)
  }
  for (const file of selected.keys()) if (isEngineInternalPath(file)) selected.delete(file)
  return selected
}

function changedFiles(facts: TreeFacts): string[] {
  const base = new Map([...facts.baseBlobs].filter(([file]) => !isEngineInternalPath(file)))
  const selected = selectedBlobs(facts)
  const files = [...new Set([...base.keys(), ...selected.keys()])].filter(file => base.get(file) !== selected.get(file)).sort()
  return files
}

export async function engineLeaseRefusal(projectRoot: string, facts: TreeFacts, holder: LeaseHolder = projectLeaseHolder()): Promise<string | null> {
  return projectLeaseRefusal(projectRoot, changedFiles(facts), holder)
}
