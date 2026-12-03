import { openBrowser } from '../../../platform/host-os/browser.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { AuthCodeListener } from './auth-code-listener.js'
import {
  buildAuthUrl,
  exchangeCodeForTokens,
  fetchProfileInfo,
  parseScopes,
} from './client.js'
import { generateCodeChallenge, generateCodeVerifier, generateState } from './crypto.js'
import type { OAuthTokens } from '../oauth-shapes/types.js'

type OAuthFlowOptions = {
  loginWithClaudeAi?: boolean
  inferenceOnly?: boolean
  expiresIn?: number
  orgUUID?: string
  loginHint?: string
  loginMethod?: string
  skipBrowserOpen?: boolean
  onBrowserOpen?: (opened: boolean) => void
  settle?: (tokens: OAuthTokens) => Promise<{ stored: boolean }>
}

type AuthUrlHandler = (autoUrl: string, manualUrl: string) => void | Promise<void>

export class OAuthService {
  private readonly codeVerifier = generateCodeVerifier()
  private readonly listener = new AuthCodeListener()
  private pendingManualResolve:
    | ((input: { authorizationCode: string; state: string }) => void)
    | null = null
  private exchanging = false
  private cancelled = false

  async startOAuthFlow(
    authUrlHandler: AuthUrlHandler,
    options?: OAuthFlowOptions,
  ): Promise<OAuthTokens> {
    const codeChallenge = generateCodeChallenge(this.codeVerifier)
    const state = generateState()
    const port = await this.listener.start()

    const loginWithClaudeAi = options?.loginWithClaudeAi === true
    const common = {
      loginWithClaudeAi,
      port,
      codeChallenge,
      state,
      ...(options?.inferenceOnly === undefined ? {} : { inferenceOnly: options.inferenceOnly }),
      ...(options?.orgUUID === undefined ? {} : { orgUUID: options.orgUUID }),
      ...(options?.loginHint === undefined ? {} : { loginHint: options.loginHint }),
      ...(options?.loginMethod === undefined ? {} : { loginMethod: options.loginMethod }),
    }
    const autoUrl = buildAuthUrl({ ...common, isManual: false })
    const manualUrl = buildAuthUrl({ ...common, isManual: true })

    const manualEntry = new Promise<{ authorizationCode: string; state: string }>(resolve => {
      this.pendingManualResolve = resolve
    })

    try {
      const winner = await Promise.race([
        this.listener
          .waitForAuthorization(state, () => {
            void (async () => {
              await authUrlHandler(autoUrl, manualUrl)
              if (options?.skipBrowserOpen !== true) {
                logForDebugging(`oauth: opening browser to ${autoUrl.split('?')[0]}`)
                const opened = await openBrowser(autoUrl)
                options?.onBrowserOpen?.(opened)
              }
            })()
          })
          .then(code => ({ authorizationCode: code, state })),
        manualEntry,
      ])

      const automaticWon = this.listener.hasPendingResponse()
      if (automaticWon) this.pendingManualResolve = null
      this.exchanging = true

      try {
        const response = await exchangeCodeForTokens(
          winner.authorizationCode,
          winner.state,
          this.codeVerifier,
          port,
          !automaticWon,
          options?.expiresIn,
        )
        const scopes = parseScopes(response.scope)
        const profile = await fetchProfileInfo(response.access_token)
        const tokens: OAuthTokens = {
          accessToken: response.access_token,
          refreshToken: response.refresh_token ?? null,
          expiresAt: Date.now() + response.expires_in * 1000,
          scopes,
          subscriptionType: profile?.subscriptionType ?? null,
          rateLimitTier: profile?.rateLimitTier ?? null,
          ...(profile?.profile === undefined ? {} : { profile: profile.profile }),
          ...(response.account !== undefined
            ? {
                tokenAccount: {
                  uuid: response.account.uuid,
                  emailAddress: response.account.email_address,
                  ...(response.organization?.uuid === undefined
                    ? {}
                    : { organizationUuid: response.organization.uuid }),
                },
              }
            : {}),
        }
        const settle = this.cancelled ? undefined : options?.settle
        let stored = false
        if (settle !== undefined) {
          try {
            stored = (await settle(tokens)).stored
          } catch (error) {
            this.listener.answer({ outcome: 'unsaved' })
            throw error
          }
        }
        const email = response.account?.email_address ?? profile?.profile.account.email
        this.listener.answer(
          this.cancelled
            ? { outcome: 'late', saved: stored }
            : {
                outcome: 'connected',
                ...(email ? { accountLabel: email } : {}),
                ...(profile?.subscriptionType ? { planBadge: profile.subscriptionType } : {}),
                credentialsSaved: stored,
              },
        )
        await this.listener.delivered()
        return tokens
      } catch (error) {
        this.listener.answer({ outcome: 'exchange-failed', failure: error })
        throw error
      }
    } catch (error) {
      this.listener.close()
      await this.listener.delivered()
      throw error
    } finally {
      this.exchanging = false
      this.listener.close()
      this.pendingManualResolve = null
    }
  }

  handleManualAuthCodeInput({
    authorizationCode,
    state,
  }: {
    authorizationCode: string
    state: string
  }): void {
    const resolve = this.pendingManualResolve
    if (resolve === null) return
    this.pendingManualResolve = null
    this.listener.close()
    resolve({ authorizationCode, state })
  }

  cleanup(): void {
    this.cancelled = true
    this.pendingManualResolve = null
    if (!this.exchanging) this.listener.close()
  }
}

