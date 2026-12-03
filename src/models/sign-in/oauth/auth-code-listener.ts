import { createServer } from 'node:http'

import { withDeadline } from '../../../platform/async/deadline.js'
import { logError } from '../../../platform/logs/errorLog.js'
import { createSignInResultSlot, type SignInResultSlot, type SignInVerdict } from '../../../platform/network/signInResultSlot.js'
import { signInPageLook } from '../../../screen/widgets/signInPageLook.js'

const TAB_FETCH_MS = 1_000

export class AuthCodeListener {
  private answers: SignInResultSlot | null = null
  private port = 0
  private readonly callbackPath: string
  private pendingVerdict: ((verdict: SignInVerdict) => void) | null = null
  private pendingResolve: ((code: string) => void) | null = null
  private pendingReject: ((error: Error) => void) | null = null
  private expectedState: string | null = null

  constructor(callbackPath: string = '/callback') {
    this.callbackPath = callbackPath
  }

  start(port: number = 0): Promise<number> {
    return new Promise<number>((resolvePromise, rejectPromise) => {
      const answers = createSignInResultSlot({
        roadKind: 'sign-in',
        look: signInPageLook(),
        providerName: 'Anthropic',
        callbackPath: this.callbackPath,
        expectedState: () => this.expectedState,
        redeem: code =>
          new Promise<SignInVerdict>(show => {
            const resolve = this.pendingResolve
            this.clearPending()
            this.pendingVerdict = show
            resolve?.(code)
          }),
        refused: ({ word }) => {
          const reject = this.pendingReject
          this.clearPending()
          reject?.(new Error(`Anthropic refused the sign-in: ${word}. Sign in again to retry.`))
          return {}
        },
        shut: () => {
          server.removeAllListeners()
          server.on('error', () => {})
          server.close()
        },
      })
      const server = createServer((request, response) => answers.handle(request, response))
      server.on('error', (error: Error) => {
        if (this.answers !== answers) {
          rejectPromise(new Error(`Failed to start the OAuth callback listener: ${error.message}`))
          return
        }
        logError(`OAuth callback listener error: ${error.message}`)
        const reject = this.pendingReject
        this.clearPending()
        this.close()
        reject?.(error)
      })
      server.listen(port, 'localhost', () => {
        this.answers = answers
        const address = server.address()
        this.port = typeof address === 'object' && address !== null ? address.port : port
        resolvePromise(this.port)
      })
    })
  }

  getPort(): number {
    return this.port
  }

  hasPendingResponse(): boolean {
    return this.pendingVerdict !== null
  }

  waitForAuthorization(state: string, onReady?: () => void): Promise<string> {
    return new Promise<string>((resolvePromise, rejectPromise) => {
      this.expectedState = state
      this.pendingResolve = resolvePromise
      this.pendingReject = rejectPromise
      onReady?.()
    })
  }

  answer(verdict: SignInVerdict): void {
    const show = this.pendingVerdict
    this.pendingVerdict = null
    show?.(verdict)
  }

  delivered(): Promise<void> {
    return this.answers === null ? Promise.resolve() : withDeadline(this.answers.closed(), TAB_FETCH_MS, () => undefined)
  }

  private clearPending(): void {
    this.pendingResolve = null
    this.pendingReject = null
  }

  close(): void {
    this.answer({ outcome: 'late' })
    this.answers?.end()
    this.clearPending()
    this.expectedState = null
  }
}
