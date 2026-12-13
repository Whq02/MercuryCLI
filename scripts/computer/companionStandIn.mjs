import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { registerSyncExit } from '../../src/platform/processes/syncExit.ts'

const statePath = process.argv[2]
const plan = process.env.PROOF_BAR_PLAN ?? 'quiet'
const text = process.env.PROOF_BAR_TEXT ?? ''
const sendAfter = process.env.PROOF_BAR_SEND_AFTER ?? ''
const [every, lag, keyCount] = (process.env.PROOF_BAR_BURST ?? '0:0:0').split(':').map(Number)
const state = { pid: process.pid, frame: { x: 500, y: 800, width: 440, height: 44 }, mark: { x: 700, y: 812 }, shown: false, private: false, keyAt: null, taken: true }
const keep = () => appendFileSync(statePath, `${JSON.stringify(state)}\n`)
const note = entry => appendFileSync(process.env.PROOF_BAR_LOG, `${JSON.stringify({ at: Date.now(), ...entry })}\n`)
const send = (type, fields = {}) => {
  note({ out: type, ...fields, sentAt: Date.now() })
  process.stdout.write(`${JSON.stringify({ v: 4, type, ...fields })}\n`)
}
let typing = null
let burst = false
let sent = false
let again = false
let stopped = false
const quiet = () => {
  if (typing !== null) clearInterval(typing)
  typing = null
}
note({ started: process.pid })
keep()
createInterface({ input: process.stdin }).on('line', row => {
  const frame = JSON.parse(row)
  note({ in: frame.type, frame })
  if (frame.type === 'hello') {
    send('ready', { input: true, ...state.mark })
  }
  if (frame.type === 'mark') {
    state.shown = true
    keep()
    send('probe', { protected: false, x: state.mark.x, y: state.mark.y })
  }
  if (frame.type === 'protect') {
    if (plan !== 'unswitched') state.private = true
    keep()
    send('probe', { protected: true, x: state.mark.x, y: state.mark.y })
  }
  if (frame.type === 'show' && plan === 'off') send('off')
  if (frame.type === 'show' && plan === 'add') {
    typing = setInterval(() => {
      state.keyAt = Date.now()
      keep()
      send('took', { at: state.keyAt })
    }, 120)
  }
  if (frame.type === 'lines' && plan === 'burst' && !burst && frame.items.some(item => item.text.includes(sendAfter))) {
    burst = true
    let remaining = keyCount
    const press = () => {
      const at = Date.now()
      state.keyAt = at
      keep()
      setTimeout(() => send('took', { at }), lag)
      if (--remaining === 0) quiet()
    }
    typing = setInterval(press, every)
    press()
  }
  if (frame.type === 'lines' && plan === 'add' && !sent && frame.items.some(item => item.text.includes(sendAfter))) {
    sent = true
    send('send', { id: 1, text })
    send('send', { id: 1, text })
  }
  if (frame.type === 'accepted' && frame.id === 1 && !again) {
    again = true
    send('send', { id: 2, text })
  }
  if (frame.type === 'accepted' && frame.id === 2 && !stopped) {
    stopped = true
    send('stop')
  }
  if (frame.type === 'stopped') quiet()
  if (frame.type === 'ended' || frame.type === 'close') process.exit(0)
}).on('close', () => process.exit(0))
registerSyncExit(code => {
  quiet()
  note({ exited: process.pid, code })
})
