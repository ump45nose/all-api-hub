import {
  BROWSER_LOGIN_FAILURE_REASONS,
  LOGIN_REDIRECT_STAGES,
  type BrowserLoginFailureReason,
} from "~/constants/browserLogin"
import {
  BROWSER_OAUTH_COMPLETION_STATUS,
  BROWSER_OAUTH_CONTENT_FAILURE_REASONS,
  BROWSER_OAUTH_REQUEST_FAILURE_REASONS,
  BROWSER_OAUTH_STATUS,
} from "~/constants/browserOAuth"
import type { AccountLoginCredential } from "~/services/apiAdapters/contracts/accountLogin"
import {
  BrowserLoginOriginMismatchError,
  createBrowserLoginContext,
  type BrowserLoginContextOptions,
  type BrowserLoginResult,
  type BrowserLoginSession,
} from "~/services/browserLogin/browserLogin"
import { BrowserLoginResponseError } from "~/services/browserLogin/contentResponse"
import { getBrowserLoginPageFailureReason } from "~/services/browserLogin/pageProtection"
import type { VerificationContext } from "~/services/browserLogin/verificationContexts"
import { clickTurnstileWithBrowserRelay } from "~/services/protectionBypass/browserRelayTurnstile"
import { isMessageReceiverUnavailableError } from "~/utils/browser/runtimeMessages"
import { createLogger } from "~/utils/core/logger"
import { isRecord } from "~/utils/core/object"

const logger = createLogger("BrowserOAuth")
const INTERACTIVE_TIMEOUT_MS = 2 * 60 * 1000
const UNATTENDED_TIMEOUT_MS = 45 * 1000
const TRUSTED_CONSENT_RETRY_INTERVAL_MS = 1_500
const TRUSTED_CONSENT_RETRY_BUDGET_MS = 75_000
export type AuthorizationReminder = Pick<
  NonNullable<VerificationContext["authorization"]>,
  "account" | "checkIn"
> & { site?: string }

export type BrowserOAuthFailureStatus = Exclude<
  BrowserLoginResult<never>,
  { status: typeof BROWSER_OAUTH_STATUS.Authenticated }
>["status"]

type BrowserOAuthFailure = {
  status: BrowserOAuthFailureStatus
  reason?: BrowserLoginFailureReason
  message?: string
}
export type BrowserOAuthContextOptions = BrowserLoginContextOptions

export type BrowserOAuthPreparation =
  { authorizationUrl: string } | BrowserOAuthFailure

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
  authorizationGuard: {
    provider: string
    reminder?: AuthorizationReminder
    approvalMayCheckIn?: boolean
    isAuthorizationRedirect?(url: URL): boolean
    isLoginPage?(url: URL): boolean
  }
  captureCredential?: (
    tabId: number,
    origin: string,
  ) => Promise<AccountLoginCredential | null>
  authorizationInteraction?: {
    action: string
    isInteractionUrl(currentUrl: URL, requestedUrl: URL): boolean
  }
  parsePreparation(response: unknown): BrowserOAuthPreparation | null
  parseCompletion(response: unknown): BrowserOAuthCompletion<Evidence>
  isAuthorizationUrl(url: URL): boolean
  isCompletionUrl(url: URL, origin: string): boolean
}

/** Shared request failures retain their outcome before provider-specific parsing. */
function contentActionFailure(
  response: unknown,
  afterCallback = false,
): BrowserOAuthFailure | null {
  if (!isRecord(response) || response.success !== false) return null
  if (
    response.reason === BROWSER_OAUTH_REQUEST_FAILURE_REASONS.Uncertain ||
    (afterCallback &&
      response.reason === BROWSER_OAUTH_REQUEST_FAILURE_REASONS.RequestFailed)
  )
    return { status: BROWSER_OAUTH_STATUS.Uncertain }
  if (
    response.reason !== BROWSER_LOGIN_FAILURE_REASONS.VerificationRequired &&
    response.reason !== BROWSER_LOGIN_FAILURE_REASONS.PageUnavailable
  )
    return null
  return {
    status:
      afterCallback || response.mutationRisk === true
        ? BROWSER_OAUTH_STATUS.Uncertain
        : response.reason === BROWSER_LOGIN_FAILURE_REASONS.VerificationRequired
          ? BROWSER_OAUTH_STATUS.InteractionRequired
          : BROWSER_OAUTH_STATUS.Failed,
    reason: response.reason,
  }
}

/** Sends site work through readiness while preserving its pre/post-callback outcome. */
async function sendOAuthSiteAction(
  session: BrowserLoginSession,
  action: string,
  afterCallback = false,
  details?: Record<string, unknown>,
): Promise<unknown> {
  try {
    return await session.sendSiteAction(action, {
      ...details,
      origin: session.input.origin,
    })
  } catch (error) {
    const reason = getBrowserLoginPageFailureReason(error)
    if (!reason) {
      if (
        afterCallback ||
        (error instanceof BrowserLoginResponseError && error.mutationRisk)
      )
        return {
          success: false,
          reason: BROWSER_OAUTH_REQUEST_FAILURE_REASONS.Uncertain,
        }
      throw error
    }
    return {
      success: false,
      reason,
      mutationRisk: afterCallback,
    }
  }
}

/**
 * The login session owns protection and timing. Only the protocol can
 * identify the signed request and decide whether consent can be repeated.
 */
async function waitForAuthorization<Evidence>(
  flow: BrowserOAuthFlow<Evidence>,
  session: BrowserLoginSession,
  authorizationUrl: URL,
): Promise<BrowserOAuthFailure | void> {
  const { input } = session
  const { authorizationGuard: guard, authorizationInteraction: interaction } =
    flow
  let approvalSent = false
  let interactionUrl: URL | undefined
  const taskTabId =
    input.useTrustedBrowserSupport &&
    ["new-api-linuxdo", "sub2api-linuxdo", "agentrouter-linuxdo"].includes(
      flow.id,
    )
      ? input.trustedTaskTabId
      : undefined
  const challengeAbort = new AbortController()
  let authorizationStarted = false
  let approvalStarted = false
  let consentAccepted = false
  let trustedConsentStarted = false
  const consentDeadline = Date.now() + TRUSTED_CONSENT_RETRY_BUDGET_MS
  let trustedConsentStopped = false
  let trustedConsentTimer: ReturnType<typeof globalThis.setTimeout> | undefined
  let wakeTrustedConsent: (() => void) | undefined
  const waitBeforeConsentRetry = () =>
    new Promise<void>((resolve) => {
      wakeTrustedConsent = resolve
      trustedConsentTimer = globalThis.setTimeout(() => {
        trustedConsentTimer = undefined
        wakeTrustedConsent = undefined
        resolve()
      }, TRUSTED_CONSENT_RETRY_INTERVAL_MS)
    })
  const stopTrustedConsent = () => {
    trustedConsentStopped = true
    if (trustedConsentTimer !== undefined)
      globalThis.clearTimeout(trustedConsentTimer)
    trustedConsentTimer = undefined
    wakeTrustedConsent?.()
    wakeTrustedConsent = undefined
  }
  const assistance = (url: URL, stage: "authorization" | "approval") => {
    // This is the same real official checkbox helper used by the standalone
    // Relay path. Only attach it to our own inactive task tab, after the native
    // OAuth interaction has been bound to the prepared flow.
    void clickTurnstileWithBrowserRelay({
      pageUrl: url.href,
      preferredTaskTabId: taskTabId,
      signal: challengeAbort.signal,
      timeoutMs: 25_000,
    })
      .then((outcome) =>
        logger.info(
          stage === "approval"
            ? "Provider approval verification stage"
            : "Provider authorization verification stage",
          { flowId: flow.id, outcome },
        ),
      )
      .catch((error: unknown) =>
        logger.warn(
          stage === "approval"
            ? `${flow.displayName} approval verification failed`
            : `${flow.displayName} provider verification failed`,
          { flowId: flow.id, error: String(error) },
        ),
      )
  }
  const runTrustedConsent = async (
    interaction: NonNullable<
      BrowserOAuthFlow<Evidence>["authorizationInteraction"]
    >,
    authorizationPageUrl: string,
    deadline: number,
  ) => {
    while (!trustedConsentStopped && Date.now() < deadline) {
      try {
        // Use the session's own origin-checked, document-readiness-gated action
        // rather than bypassing the merged protection lifecycle. One native
        // consent request is outstanding at a time. The handler waits for its
        // real Allow control, which LinuxDO may reveal only after a second
        // official human verification on the approval route.
        const response = await session.sendAuthorizationAction(
          interaction.action,
          authorizationPageUrl,
          challengeAbort.signal,
          { authorizationUrl: authorizationPageUrl },
          guard.approvalMayCheckIn
            ? BROWSER_LOGIN_FAILURE_REASONS.AuthorizationUnconfirmed
            : undefined,
        )
        if (isRecord(response) && response.success === true) {
          consentAccepted = true
          // The native Allow control was clicked successfully. Its pending risk
          // must not turn an otherwise confirmed authorization into uncertain.
          session.clearPendingAuthorization()
          return
        }
        if (isRecord(response) && response.success === false)
          session.clearPendingAuthorization()
        if (trustedConsentStopped) return
        // Only an explicit reply proving the allow control was absent (or the
        // page changed before any click) is safe to check again. Any unknown
        // reply or lost message could follow a click and must remain pending.
        if (
          !isRecord(response) ||
          response.reason !==
            BROWSER_OAUTH_CONTENT_FAILURE_REASONS.AuthorizationControlUnavailable
        )
          return
      } catch (error) {
        if (trustedConsentStopped) return
        if (
          !(error instanceof BrowserLoginOriginMismatchError) &&
          !isMessageReceiverUnavailableError(error)
        )
          return
        // The content receiver or its document was not available, so this
        // delivery did not receive a native action reply. Wait for the same
        // prepared task tab and retry the read-only readiness check later.
        logger.warn(`${flow.displayName} native consent not yet delivered`, {
          flowId: flow.id,
          error: String(error),
        })
      }
      if (trustedConsentStopped) return
      await waitBeforeConsentRetry()
    }
  }
  const timeout = await session
    .waitForProtectedRedirect({
      timeoutMs:
        !taskTabId && input.attended === false
          ? UNATTENDED_TIMEOUT_MS
          : INTERACTIVE_TIMEOUT_MS,
      notice: {
        site: guard.reminder?.site ?? flow.displayName,
        provider: guard.provider,
        account: guard.reminder?.account ?? input.expectedIdentity ?? "",
        checkIn: guard.reminder?.checkIn ?? false,
      },
      isComplete: (url) => flow.isCompletionUrl(url, input.origin),
      stageFor(url) {
        if (
          taskTabId &&
          consentAccepted &&
          !approvalStarted &&
          url.protocol === "https:" &&
          url.origin === "https://connect.linux.do" &&
          /^\/oauth2\/approve\/[A-Za-z0-9_-]+$/.test(url.pathname)
        ) {
          approvalStarted = true
          // Only after the real native Allow click succeeded can LinuxDO show
          // its second official human check on this approval route. It belongs
          // to the same owned task, not a user tab or a previously unrelated
          // Cloudflare page.
          assistance(url, "approval")
        }
        if (approvalSent) return
        if (interaction) {
          interactionUrl = undefined
          if (!interaction.isInteractionUrl(url, authorizationUrl))
            return guard.isAuthorizationRedirect?.(url)
              ? LOGIN_REDIRECT_STAGES.Provider
              : undefined
          // Sub2API starts at the site and redirects to the bound provider URL.
          interactionUrl = url
          // A managed widget is interactive only after its document finishes
          // loading and Chrome has visibility. The old merged branch dispatched
          // on an incomplete document or an arbitrary redirect query before the
          // real allow control existed. Only wait for / send it when this is our
          // explicitly created trusted task and the native OAuth interaction matches.
          if (taskTabId && url.href === authorizationUrl.href) {
            if (!authorizationStarted) {
              authorizationStarted = true
              assistance(url, "authorization")
            }
            // The generic merged guard runs once when a document first reports
            // ready. On a managed interactive challenge the native Allow link
            // may not exist yet, and its first response is control-unavailable.
            // Keep checking the same already-bound official page until that
            // real control appears; never repeat the native consent action
            // after a response accepting or possibly having sent a click.
          }
          return LOGIN_REDIRECT_STAGES.Provider
        }
        if (
          url.href === authorizationUrl.href ||
          guard.isAuthorizationRedirect?.(url)
        )
          return guard.isAuthorizationRedirect && url.origin === input.origin
            ? LOGIN_REDIRECT_STAGES.Site
            : LOGIN_REDIRECT_STAGES.Provider
      },
      async onReady(signal) {
        if (!interaction || !interactionUrl || approvalSent) return
        // The generic merged interaction normally runs during onReady, when a
        // challenge can still hide LinuxDO's Allow link. For an explicitly
        // bound trusted task, the sequential loop below is the only consent
        // caller. It waits for the actual official Allow control and never
        // dispatches the same action directly from onReady.
        if (taskTabId) {
          if (!trustedConsentStarted) {
            trustedConsentStarted = true
            void runTrustedConsent(
              interaction,
              interactionUrl.href,
              consentDeadline,
            ).finally(() => {
              if (!consentAccepted) session.clearPendingAuthorization()
            })
          }
          return
        }
        approvalSent = true
        try {
          const response = await session.sendAuthorizationAction(
            interaction.action,
            interactionUrl.href,
            signal,
            {
              authorizationUrl: interactionUrl.href,
            },
            guard.approvalMayCheckIn
              ? BROWSER_LOGIN_FAILURE_REASONS.AuthorizationUnconfirmed
              : undefined,
          )
          consentAccepted = isRecord(response) && response.success === true
          if (
            isRecord(response) &&
            response.success === false &&
            (response.reason ===
              BROWSER_OAUTH_CONTENT_FAILURE_REASONS.AuthorizationControlUnavailable ||
              response.reason ===
                BROWSER_OAUTH_CONTENT_FAILURE_REASONS.UnexpectedPage)
          )
            approvalSent = false
        } catch (error) {
          // Delivery failures may be retried. A lost response cannot rule out a click.
          if (
            error instanceof BrowserLoginOriginMismatchError ||
            isMessageReceiverUnavailableError(error)
          )
            approvalSent = false
          throw error
        } finally {
          if (!approvalSent) session.clearPendingAuthorization()
        }
      },
    })
    .finally(() => {
      stopTrustedConsent()
      challengeAbort.abort()
    })
  if (!timeout) return
  if (session.pendingAuthorization)
    return {
      status: BROWSER_OAUTH_STATUS.Uncertain,
      reason: session.pendingAuthorization,
    }
  if (!timeout.verification && !guard.isLoginPage) throw timeout.error
  return {
    status: BROWSER_OAUTH_STATUS.InteractionRequired,
    reason:
      timeout.verification === LOGIN_REDIRECT_STAGES.Site
        ? BROWSER_LOGIN_FAILURE_REASONS.VerificationRequired
        : timeout.verification
          ? BROWSER_LOGIN_FAILURE_REASONS.AuthorizationVerificationRequired
          : timeout.lastUrl && guard.isLoginPage?.(timeout.lastUrl)
            ? BROWSER_LOGIN_FAILURE_REASONS.ProviderLoginPage
            : BROWSER_LOGIN_FAILURE_REASONS.AuthorizationTimeout,
  }
}

/** Executes OAuth navigation and completion inside the shared account session. */
async function executeOAuth<Evidence>(
  flow: BrowserOAuthFlow<Evidence>,
  session: BrowserLoginSession,
): Promise<BrowserLoginResult<Evidence>> {
  const { input } = session
  const prepareResponse = await sendOAuthSiteAction(
    session,
    flow.prepareAction,
    false,
    flow.prepareDetails,
  )
  const prepared =
    contentActionFailure(prepareResponse) ??
    flow.parsePreparation(prepareResponse)
  if (!prepared) {
    const message = `${flow.displayName} OAuth could not be prepared.`
    logger.warn(message, {
      flowId: flow.id,
      requestId: input.requestId,
      reason:
        isRecord(prepareResponse) &&
        prepareResponse.reason ===
          BROWSER_OAUTH_REQUEST_FAILURE_REASONS.RequestFailed
          ? BROWSER_OAUTH_REQUEST_FAILURE_REASONS.RequestFailed
          : BROWSER_LOGIN_FAILURE_REASONS.InvalidResponse,
    })
    return {
      status: BROWSER_OAUTH_STATUS.Failed,
      reason: BROWSER_LOGIN_FAILURE_REASONS.OAuthPreparationFailed,
      message,
    }
  }
  if ("status" in prepared) return prepared
  const authorizationUrl = new URL(prepared.authorizationUrl)
  if (!flow.isAuthorizationUrl(authorizationUrl)) {
    throw new Error(`${flow.displayName} returned an invalid OAuth URL.`)
  }

  await session.navigate(authorizationUrl.href)
  const failure = await waitForAuthorization(flow, session, authorizationUrl)
  if (failure) return failure

  const completionResponse = await sendOAuthSiteAction(
    session,
    flow.completeAction,
    true,
  )
  const completed =
    contentActionFailure(completionResponse, true) ??
    flow.parseCompletion(completionResponse)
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
