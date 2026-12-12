import type { DoorPart } from '../seam.ts'
import { sendNotices } from './notices.ts'
import { pairPhones } from './pairing.ts'

export const awayPart: DoorPart = door => {
  sendNotices(door, pairPhones(door))
}
