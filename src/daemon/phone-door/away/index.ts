import type { DoorPart } from '../seam.ts'
import { sendNotices } from './notices.ts'
import { pairPhones } from './pairing.ts'

export { pairedPhonesIn, unpairIn, type PairedPhone } from './pairing.ts'
export { closePhoneReach, rememberedPhoneReach, type TailscaleLack } from './reach.ts'

export const awayPart: DoorPart = door => {
  sendNotices(door, pairPhones(door))
}
