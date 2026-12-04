import { createContext } from 'react'
import { EMPTY_LOOKUPS, type MessageLookups } from '../../engine/messages/lookups.js'

export const TranscriptLookupsContext = createContext<MessageLookups>(EMPTY_LOOKUPS)
