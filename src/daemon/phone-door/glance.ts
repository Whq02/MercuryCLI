import { z } from 'zod'

export const PHONE_GLANCE_MS = 10_000
export const PHONE_IDLE_MS = 60_000
export const phoneGlance = z.object({
  at: z.number(),
  reach: z.enum(['ready', 'consent', 'off', 'unreachable']),
})
export type PhoneGlance = z.infer<typeof phoneGlance>
