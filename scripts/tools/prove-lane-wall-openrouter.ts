#!/usr/bin/env bun
import { finish, proveHoldRoad, proveWallReads, proveWindowFact, type Fixture, type LimitWindow } from './lane-wall-rig.ts'

{
  let window: LimitWindow = { state: 'clear' }
  const fixture: Fixture = { family: 'openrouter', window: () => window }
  const setWindow = (w: LimitWindow): void => {
    window = w
  }

  proveWallReads(fixture, 'OpenRouter', setWindow)
  proveWindowFact('openrouter', 'OpenRouter')
  await proveHoldRoad(fixture, 'OpenRouter', setWindow, 'openrouter-shell')
}

{
  let window: LimitWindow = { state: 'clear' }
  const fixture: Fixture = { family: 'gemini', window: () => window }
  const setWindow = (w: LimitWindow): void => {
    window = w
  }

  proveWallReads(fixture, 'Gemini', setWindow)
  proveWindowFact('gemini', 'Gemini')
  await proveHoldRoad(fixture, 'Gemini', setWindow, 'gemini-shell')
}

{
  let window: LimitWindow = { state: 'clear' }
  const fixture: Fixture = { family: 'huggingface', window: () => window }
  const setWindow = (w: LimitWindow): void => {
    window = w
  }

  proveWallReads(fixture, 'Hugging Face', setWindow)
  proveWindowFact('huggingface', 'Hugging Face')
  await proveHoldRoad(fixture, 'Hugging Face', setWindow, 'huggingface-shell')
}
finish()
