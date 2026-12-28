import {
  BROWSER_OAUTH_COMPLETION_STATUS,
  BROWSER_OAUTH_STATUS,
} from "~/constants/browserOAuth"
import {
  createBrowserLoginContext,
  type BrowserLoginContextOptions,
  type BrowserLoginResult,
  type BrowserLoginSession,
} from "~/services/browserLogin/browserLogin"
import { clickTurnstileWithBrowserRelay } from "~/services/protectionBypass/browserRelayTurnstile"
import { isMessageReceiverUnavailableError } from "~/utils/browser/runtimeMessages"
import { getErrorMessage } from "~/utils/core/error"
import { createLogger } from "~/utils/core/logger"

const logger = createLogger("BrowserOAuth")
const INTERACTIVE_TIMEOUT_MS = 2 * 60 * 1000
const UNATTENDED_TIMEOUT_MS = 45 * 1000
const TRUSTED_CONSENT_RETRY_INTERVAL_MS = 1_500
const TRUSTED_CONSENT_RETRY_BUDGET_MS = 75_000
export type BrowserOAuthFailureStatus = Exclude<
  BrowserLoginResult<never>,
  { status: typeof BROWSER_OAUTH_STATUS.Authenticated }
>["status"]

type BrowserOAuthFailure = {
  status: BrowserOAuthFailureStatus
  message?: string
}
export type BrowserOAuthContextOptions = BrowserLoginContextOptions

export type BrowserOAuthPreparation =
  | { authorizationUrl: string }
  | BrowserOAuthFailure

export type BrowserOAuthCompletion<Evidence> =
  | {
      status: typeof BROWSER_OAUTH_COMPLETION_STATUS.Verified
      identity: string
      evidence: Evidence
    }
  | { status: typeof BROWSER_OAUTH_COMPLETION_STATUS.Invalid; message?: string }
  | BrowserOAuthFailure

export interface BrowserOAuthFlow<Evidence> {
  id: string
  concurrencyKey: string
  displayName: string
  loginPath: string
  prepareAction: string
  prepareDetails?: Record<string, unknown>
  completeAction: string
  clearEvidenceAction: string
  authorizationInteraction?: {
    action: string
    isInteractionUrl(currentUrl: URL, requestedUrl: URL): boolean
  }
  parsePreparation(response: unknown): BrowserOAuthPreparation | null
  parseCompletion(response: unknown): BrowserOAuthCompletion<Evidence>
  isAuthorizationUrl(url: URL): boolean
  isCompletionUrl(url: URL, origin: string): boolean
}

/** Executes OAuth navigation and completion inside the shared account session. */
async function executeOAuth<Evidence>(
  flow: BrowserOAuthFlow<Evidence>,
  session: BrowserLoginSession,
): Promise<BrowserLoginResult<Evidence>> {
  const { input } = session
  const prepareResponse = await session.send<unknown>(flow.prepareAction, {
    ...flow.prepareDetails,
    origin: input.origin,
  })
  const prepared = flow.parsePreparation(prepareResponse)
  if (!prepared) {
    throw new Error(`${flow.displayName} OAuth could not be prepared.`)
  }
  if ("status" in prepared) return prepared
  const authorizationUrl = new URL(prepared.authorizationUrl)
  if (!flow.isAuthorizationUrl(authorizationUrl)) {
    throw new Error(`${flow.displayName} returned an invalid OAuth URL.`)
  }

  await session.navigate(authorizationUrl.href)
  const handledInteractionUrls = new Set<string>()
  const challengeAbort = new AbortController()
  // Only explicit check-in recovery opts in. It uses the exact newly-created
  // trusted task tab, never an arbitrary existing page or another provider.
  const trustedTaskTabId =
    input.useTrustedBrowserSupport === true &&
    (flow.id === "new-api-linuxdo" ||
      flow.id === "sub2api-linuxdo" ||
      flow.id === "agentrouter-linuxdo")
      ? input.trustedTaskTabId
      : undefined
  let challengeRequested = false
  let consentAccepted = false
  let approvalChallengeRequested = false
  let consentLoopStarted = false
  let consentStopped = false
  let consentTimer: ReturnType<typeof globalThis.setTimeout> | undefined
  let wakeConsent: (() => void) | undefined
  const waitBeforeConsentRetry = () =>
    new Promise<void>((resolve) => {
      wakeConsent = resolve
      consentTimer = globalThis.setTimeout(() => {
        consentTimer = undefined
        wakeConsent = undefined
        resolve()
      }, TRUSTED_CONSENT_RETRY_INTERVAL_MS)
    })
  const stopConsent = () => {
    consentStopped = true
    if (consentTimer !== undefined) globalThis.clearTimeout(consentTimer)
    consentTimer = undefined
    wakeConsent?.()
    wakeConsent = undefined
  }

  const runTrustedConsent = async (
    interaction: NonNullable<
      BrowserOAuthFlow<Evidence>["authorizationInteraction"]
    >,
    deadline: number,
    expectedAuthorizationUrl: string,
  ) => {
    while (!consentStopped && Date.now() < deadline) {
      let response: unknown
      try {
        // Exactly one native consent request is outstanding at a time. The
        // handler may wait for its native allowed control; never overlap sends,
        // because an already-dispatched click must not be replayed concurrently.
        response = await session.send(interaction.action, {
          // Validate the actual IdP page produced by this prepared flow,
          // already bound by isInteractionUrl above.
          authorizationUrl: expectedAuthorizationUrl,
        })
      } catch (error) {
        if (isMessageReceiverUnavailableError(error)) {
          // The tab may still be finishing navigation or landing in its
          // provider document. Wait before checking for the allowed control.
          if (consentStopped) return
          await waitBeforeConsentRetry()
          continue
        }
        logger.warn(
          `${flow.displayName} OAuth authorization interaction failed`,
          {
            error: getErrorMessage(error),
            flowId: flow.id,
            requestId: input.requestId,
          },
        )
      }
      if (
        !!response &&
        typeof response === "object" &&
        "success" in response &&
        response.success === true
      ) {
        // The native Allow control was clicked on our bound authorization
        // page. LinuxDO may show a second official challenge on its approval
        // route before returning to the site; that page is handled below.
        consentAccepted = true
        return
      }
      if (consentStopped) return
      await waitBeforeConsentRetry()
    }
  }

  try {
    await session.waitForTab(
      (tab) => {
        if (tab.status !== "complete" || !tab.url) return false
        try {
          return flow.isCompletionUrl(new URL(tab.url), input.origin)
        } catch {
          return false
        }
      },
      input.useTrustedBrowserSupport === true
        ? INTERACTIVE_TIMEOUT_MS
        : input.attended === false
          ? UNATTENDED_TIMEOUT_MS
          : INTERACTIVE_TIMEOUT_MS,
      (tab) => {
        const interaction = flow.authorizationInteraction
        if (!interaction || !tab.url) return

        try {
          const currentUrl = new URL(tab.url)
          if (
            trustedTaskTabId &&
            consentAccepted &&
            !approvalChallengeRequested &&
            tab.status === "complete" &&
            currentUrl.protocol === "https:" &&
            currentUrl.origin === "https://connect.linux.do" &&
            /^\/oauth2\/approve\/[A-Za-z0-9_-]+$/.test(currentUrl.pathname)
          ) {
            approvalChallengeRequested = true
            // The official Allow link opened this exact LinuxDO approval
            // route. Complete its presence check only on the task tab we
            // created; never click an unrelated Cloudflare page or a user tab.
            void clickTurnstileWithBrowserRelay({
              pageUrl: currentUrl.href,
              preferredTaskTabId: trustedTaskTabId,
              signal: challengeAbort.signal,
              timeoutMs: 25_000,
            })
              .then((outcome) => {
                logger.info("Provider approval verification stage", {
                  flowId: flow.id,
                  outcome,
                })
              })
              .catch((error: unknown) => {
                logger.warn(
                  `${flow.displayName} approval verification failed`,
                  {
                    error: getErrorMessage(error),
                    flowId: flow.id,
                  },
                )
              })
          }
          if (!interaction.isInteractionUrl(currentUrl, authorizationUrl))
            return

          if (
            trustedTaskTabId &&
            tab.status === "complete" &&
            !challengeRequested
          ) {
            challengeRequested = true
            // LinuxDO's official human check is completed on this task's own
            // attached tab through the existing trusted-input Relay helper.
            // It clicks at most the single visible challenge checkbox on the
            // exact prepared HTTPS origin/path. No token is read, no answer
            // submitted, and no existing user tab is clicked.
            void clickTurnstileWithBrowserRelay({
              pageUrl: authorizationUrl.href,
              preferredTaskTabId: trustedTaskTabId,
              signal: challengeAbort.signal,
              timeoutMs: 25_000,
            })
              .then((outcome) => {
                logger.info("Provider authorization verification stage", {
                  flowId: flow.id,
                  outcome,
                })
              })
              .catch((error: unknown) => {
                logger.warn(
                  `${flow.displayName} provider verification failed`,
                  {
                    error: getErrorMessage(error),
                    flowId: flow.id,
                  },
                )
              })
          }

          if (trustedTaskTabId) {
            if (consentLoopStarted) return
            consentLoopStarted = true
            // The native allowed control appears only after verification. Poll
            // sequentially for a bounded interval while the same task tab stays
            // on the exact authorization URL. No other page is ever approved.
            void runTrustedConsent(
              interaction,
              Date.now() + TRUSTED_CONSENT_RETRY_BUDGET_MS,
              currentUrl.href,
            )
            return
          }

          if (handledInteractionUrls.has(currentUrl.href)) return
          handledInteractionUrls.add(currentUrl.href)
          void session
            .send(interaction.action, {
              authorizationUrl: currentUrl.href,
            })
            .catch((error) => {
              if (isMessageReceiverUnavailableError(error)) {
                handledInteractionUrls.delete(currentUrl.href)
              }
              logger.warn(
                `${flow.displayName} OAuth authorization interaction failed`,
                {
                  error: getErrorMessage(error),
                  flowId: flow.id,
                  requestId: input.requestId,
                },
              )
            })
        } catch {
          // Ignore incomplete or invalid intermediate tab URLs.
        }
      },
    )
  } finally {
    stopConsent()
    challengeAbort.abort()
  }

  await session.assertOrigin()
  const completionResponse = await session.send<unknown>(flow.completeAction, {
    origin: input.origin,
  })
  const completed = flow.parseCompletion(completionResponse)
  if (
    completed.status !== BROWSER_OAUTH_COMPLETION_STATUS.Verified &&
    completed.status !== BROWSER_OAUTH_COMPLETION_STATUS.Invalid
  ) {
    return completed
  }
  if (completed.status === BROWSER_OAUTH_COMPLETION_STATUS.Invalid) {
    throw new Error(
      completed.message ?? `${flow.displayName} OAuth could not be verified.`,
    )
  }
  if (
    input.expectedIdentity !== undefined &&
    completed.identity !== input.expectedIdentity
  ) {
    return {
      status: BROWSER_OAUTH_STATUS.IdentityMismatch,
      message: `The OAuth login belongs to a different ${flow.displayName} account.`,
    }
  }

  return {
    status: BROWSER_OAUTH_STATUS.Authenticated,
    evidence: completed.evidence,
    identity: completed.identity,
  }
}

/** Creates an OAuth protocol on the shared browser login lifecycle. */
export function createBrowserOAuthContext<Evidence>(
  flow: BrowserOAuthFlow<Evidence>,
  options: BrowserOAuthContextOptions = {},
) {
  return createBrowserLoginContext<Evidence>(
    { ...flow, execute: (session) => executeOAuth(flow, session) },
    options,
  )
}
