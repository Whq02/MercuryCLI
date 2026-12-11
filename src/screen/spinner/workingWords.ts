import { createStore } from '../../platform/primitives/store.js'

const held = createStore<string | null>(null)

export const readWorkingWords = held.getState
export const subscribeWorkingWords = held.subscribe

export async function withWorkingWords<T>(words: string, work: () => Promise<T>): Promise<T> {
  held.setState(() => words)
  try {
    return await work()
  } finally {
    held.setState(() => null)
  }
}
