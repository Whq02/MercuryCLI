import type { DoorPart } from '../seam.ts'
import { pairPhones } from './pairing.ts'

export const awayPart: DoorPart = door => {
  pairPhones(door)
}
