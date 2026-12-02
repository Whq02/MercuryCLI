import { projectLeaseHolder, projectLeaseRefusal, type LeaseHolder } from '../../../crew/leases/door.js'
import { selectedTreeChanges, type ProofTreeFacts } from './proofDrift.js'

export async function engineLeaseRefusal(projectRoot: string, facts: ProofTreeFacts, holder: LeaseHolder = projectLeaseHolder()): Promise<string | null> {
  return projectLeaseRefusal(projectRoot, selectedTreeChanges(facts).files, holder)
}
