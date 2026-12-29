import {
  CHECK_IN_METHOD_AVAILABILITIES,
  CHECK_IN_METHOD_TODAY_STATUSES,
} from "~/constants/checkIn"
import { RuntimeActionIds } from "~/constants/runtimeActions"
import { readAccountBrowserIdentityFromTab } from "~/services/accountBrowserSession/identityReader"
import { normalizeAccountIdentity } from "~/services/accounts/identity/accountIdentity"
import {
  resolveAccountSiteRouteUrl,
  SITE_ROUTE_KINDS,
} from "~/services/accounts/utils/siteRouteResolver"
import {
  fetchLoxoCheckInStatus,
  performLoxoCheckIn,
} from "~/services/apiService/sub2api/checkin/loxoCheckIn"
import {
  LOXO_CHECK_IN_ENDPOINT,
  LOXO_CHECK_IN_ERROR_CODES,
} from "~/services/apiService/sub2api/checkin/loxoCheckInProtocol"
import type { Sub2ApiCheckInStatusAuth } from "~/services/apiService/sub2api/checkin/statusAuthentication"
import { ApiError } from "~/services/apiTransport/errors"
import type { ApiServiceRequest } from "~/services/apiTransport/type"
import {
  LOXO_CHECKIN_ORIGIN,
  LOXO_CHECKIN_URL,
} from "~/services/personalSites/sites"
import {
  clickTurnstileWithBrowserRelay,
  isBrowserRelayAvailable,
} from "~/services/protectionBypass/browserRelayTurnstile"
import type { SiteAccount } from "~/types"
import {
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
  getAutoCheckinSkipReasonTranslationKey,
} from "~/types/autoCheckin"
import { TURNSTILE_PRE_TRIGGER_KINDS } from "~/types/turnstile"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { getAllTabs } from "~/utils/browser/tabs"
import { safeRandomUUID } from "~/utils/core/identifier"
import { createLogger } from "~/utils/core/logger"

import {
  AUTO_CHECKIN_ERROR_CATEGORIES,
  classifyAutoCheckinError,
} from "../errors"
import { recoverCheckinBrowserLogin } from "./checkinBrowserLoginRecovery"
import type {
  AutoCheckinProvider,
  AutoCheckinProviderContext,
  AutoCheckinProviderReadContext,
} from "./contracts"
import { clickNativeCheckInPageAction } from "./nativeCheckInPageAction"
import {
  CheckInPageRedirectError,
  prepareNewApiBrowserPage,
  withFocusedTab,
} from "./newApiBrowserSession"
import { AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS as messages } from "./shared"
import {
  getBoundCheckInPageHandoff,
  withSub2ApiCheckInExecution,
} from "./sub2apiExecution"
import {
  createSub2ApiCheckInMutationRequest,
  createSub2ApiCheckInReadRequest,
  failedSub2ApiCheckIn,
  getSub2ApiCheckInReadiness,
  mapSub2ApiCheckInMutationError,
  readUsdAwards,
  toSub2ApiCheckInStatus,
} from "./sub2apiShared"
import { resolveVerificationContinuation } from "./verificationContinuationPreference"

const logger = createLogger("LoxoCheckIn")
/**
 * lOXO mounts its widget only after its own status read resolves.
 *
 * Verified live: the tab reports `complete` while the page still shows its
 * loading card, and `.cf-turnstile` exists only after
 * `GET /api/v1/user/check-in` returns `captcha_required: true` with
 * `checked_in_today: false`. Sampling at load time therefore reports "no
 * widget" for a page that is about to show one.
 */
const LOXO_TURNSTILE_MOUNT_GRACE_MS = 10_000

const LOXO_CHECKIN_BUTTON_SELECTOR = '[data-testid="check-in-button"]'
const LOXO_TURNSTILE_WAIT_MS = 30_000
const LOXO_CONFIRMATION_TIMEOUT_MS = 12_000
const LOXO_CONFIRMATION_INTERVAL_MS = 800

/** The normal signed-out result used by the existing OAuth recovery branch. */
function nativePageIdentityMissing(signedOut = false) {
  return {
    signedOut,
    status: CHECKIN_RESULT_STATUS.FAILED as typeof CHECKIN_RESULT_STATUS.FAILED,
    reasonCode: AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED,
    messageKey: messages.nativePageIdentityMissing,
    messageParams: { checkInUrl: LOXO_CHECKIN_URL },
  }
}

/**
 * Complete lOXO's interactive check-in in the site's own signed-in page.
 *
 * The page only mounts an interactive Turnstile for the authenticated user.
 * A backgrounded widget reports auto_timeout without ever issuing a token, so
 * the regular-profile page is brought to the foreground, the existing trusted
 * browser-relay click is used on Cloudflare's checkbox, and the official widget
 * must then produce its token before the site's own claim button is clicked.
 * No token is fabricated or sent by the extension. A possible submission is
 * never replayed; a fresh authenticated status read decides the outcome.
 */
async function claimOnCheckInPage(
  account: SiteAccount,
  context: AutoCheckinProviderContext,
  request: ApiServiceRequest,
) {
  let resource: Awaited<ReturnType<typeof prepareNewApiBrowserPage>>
  try {
    // Always use a fresh page. A legacy signed-out lOXO tab can still report
    // /check-in while rendering /login; reusing it wastes a retry or loops.
    resource = await prepareNewApiBrowserPage(LOXO_CHECKIN_URL, {
      forceNew: true,
    })
  } catch (error) {
    // The site redirected our new check-in page to /login. This is the normal
    // signed-out signal and must reach the native OAuth recovery below rather
    // than escape as a generic upstream_error before any recovery is tried.
    if (error instanceof CheckInPageRedirectError)
      return nativePageIdentityMissing(error.signedOut)
    throw error
  }
  try {
    const expectedUserId = normalizeAccountIdentity(account.account_info?.id)
    if (!expectedUserId) return nativePageIdentityMissing(false)
    const allTabs = await getAllTabs()
    const candidates = allTabs.filter(
      (candidate): candidate is typeof candidate & { id: number } =>
        candidate.id != null &&
        candidate.url === LOXO_CHECKIN_URL &&
        candidate.incognito !== true,
    )
    if (!candidates.length) {
      // forceNew prepared a fresh page that resource.release() closes in finally
      // before recovery inspects open tabs; absence of /check-in means the new
      // page already normalized away (e.g. to /login) without a session.
      return nativePageIdentityMissing(true)
    }
    // A stale or extension-reloaded tab can remain listed without a receiver.
    // Check each same-origin page without interacting with it, and operate
    // only on the page that proves this account. A different signed-in user is
    // reported rather than silently ignored. Use the full tab snapshot for
    // focus restoration, including tabs that are not candidates.
    let proved: { tab: (typeof candidates)[number] } | undefined
    let observedOther = false
    for (const candidate of candidates) {
      const identity = await readAccountBrowserIdentityFromTab({
        tabId: candidate.id,
        baseUrl: LOXO_CHECKIN_URL,
        siteType: account.site_type,
        candidateUserIds: [expectedUserId!],
      })
      if (identity === expectedUserId) {
        proved = { tab: candidate }
        break
      }
      if (identity != null) observedOther = true
    }
    if (!proved) {
      return {
        status: CHECKIN_RESULT_STATUS.FAILED,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED,
        messageKey: observedOther
          ? messages.nativePageIdentityMismatch
          : messages.nativePageIdentityMissing,
        messageParams: { checkInUrl: LOXO_CHECKIN_URL },
      }
    }
    const { tab } = proved
    const tabId = tab.id
    return await withFocusedTab(tab, allTabs, async () => {
      const solverController = new AbortController()
      const solverAttempt = clickTurnstileWithBrowserRelay({
        pageUrl: LOXO_CHECKIN_URL,
        signal: solverController.signal,
        timeoutMs: LOXO_TURNSTILE_WAIT_MS,
      }).catch(() => "unavailable" as const)
      let tokenResponse: {
        success?: boolean
        status?: string
        token?: string
      } | null
      try {
        tokenResponse = await sendTabMessageWithRetry<{
          success?: boolean
          status?: string
          token?: string
        }>(
          tabId,
          {
            action: RuntimeActionIds.ContentWaitForTurnstileToken,
            requestId: safeRandomUUID(`loxo-page-turnstile-${account.id}`),
            timeoutMs: LOXO_TURNSTILE_WAIT_MS,
            expectWidgetMs: LOXO_TURNSTILE_MOUNT_GRACE_MS,
            preTrigger: { kind: TURNSTILE_PRE_TRIGGER_KINDS.None },
          },
          { maxAttempts: 1, frameId: 0 },
        )
      } catch {
        tokenResponse = null
      } finally {
        solverController.abort()
      }
      const solverResult = await solverAttempt
      const officialToken =
        tokenResponse?.success === true &&
        tokenResponse.status === "token_obtained" &&
        typeof tokenResponse.token === "string" &&
        tokenResponse.token.trim().length > 0
      if (!officialToken) {
        logger.info("lOXO page verification did not issue a token", {
          origin: LOXO_CHECKIN_URL,
          solverResult,
          status: tokenResponse?.status ?? "wait_failed",
        })
        return {
          status: CHECKIN_RESULT_STATUS.UNCERTAIN,
          reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
          messageKey: messages.nativePageStatusUnconfirmed,
          messageParams: { checkInUrl: LOXO_CHECKIN_URL },
        }
      }
      logger.info("lOXO page verification token ready", {
        origin: LOXO_CHECKIN_URL,
        solverResult,
      })

      let trigger: {
        success?: boolean
        clicked?: boolean
        reason?: string
      } | null
      if (
        context.beforeRecoveredMutation &&
        !(await context.beforeRecoveredMutation())
      )
        return failedSub2ApiCheckIn(
          AUTO_CHECKIN_SKIP_REASON.ACCOUNT_UNAVAILABLE,
        )
      try {
        if (context.mutationLifecycle)
          context.mutationLifecycle.dispatched = true
        trigger = await sendTabMessageWithRetry(
          tabId,
          {
            action: RuntimeActionIds.ContentTriggerCheckinPageAction,
            requestId: safeRandomUUID(`loxo-page-claim-${account.id}`),
            trigger: {
              kind: TURNSTILE_PRE_TRIGGER_KINDS.ClickSelector,
              selector: LOXO_CHECKIN_BUTTON_SELECTOR,
              targetWaitMs: 5_000,
            },
          },
          { maxAttempts: 1, frameId: 0 },
        )
      } catch {
        trigger = null
      }
      if (trigger?.clicked !== true) {
        return {
          status: CHECKIN_RESULT_STATUS.UNCERTAIN,
          reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
          messageKey: messages.nativePageStatusUnconfirmed,
          messageParams: { checkInUrl: LOXO_CHECKIN_URL },
        }
      }

      const deadline = Date.now() + LOXO_CONFIRMATION_TIMEOUT_MS
      while (Date.now() < deadline) {
        const confirmed = await fetchLoxoCheckInStatus(request).catch(
          () => undefined,
        )
        if (confirmed?.checkedInToday) {
          return {
            status: CHECKIN_RESULT_STATUS.SUCCESS,
            awards: readUsdAwards(account, confirmed.todayReward, {
              operation: LOXO_CHECK_IN_ENDPOINT,
              field: "today_reward",
            }),
          }
        }
        await new Promise((resolve) =>
          setTimeout(resolve, LOXO_CONFIRMATION_INTERVAL_MS),
        )
      }
      return {
        status: CHECKIN_RESULT_STATUS.UNCERTAIN,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
        messageKey: messages.nativePageStatusUnconfirmed,
        messageParams: { checkInUrl: LOXO_CHECKIN_URL },
      }
    })
  } finally {
    await resource.release().catch(() => {})
  }
}

/** Recover only a signed-out page and never replay an uncertain claim. */
async function claimWithBrowserRecovery(
  account: SiteAccount,
  context: AutoCheckinProviderContext,
  request: ApiServiceRequest,
) {
  const firstAttempt = await claimOnCheckInPage(account, context, request)
  if (
    firstAttempt.status !== CHECKIN_RESULT_STATUS.FAILED ||
    firstAttempt.reasonCode !==
      AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED ||
    firstAttempt.messageKey !== messages.nativePageIdentityMissing
  ) {
    return firstAttempt
  }

  // An expired website session redirects its own page to /login. Only that
  // explicit signed-in-page proof triggers an official OAuth re-login; a
  // missing identity caused by a transient messaging failure must not sign
  // the user out. No widget or claim has been touched before this point.
  // claimOnCheckInPage used a new page, never a pre-existing signed-in tab.
  // Its identity-missing signal therefore proves that fresh native /check-in
  // did not have the saved account's session, whether it ended open at that
  // path or redirected to /login. No widget or claim has been touched.
  const loginPage =
    ("signedOut" in firstAttempt && firstAttempt.signedOut) ||
    (await getAllTabs()).some((tab) => {
      try {
        if (!tab.url || tab.incognito === true) return false
        const url = new URL(tab.url)
        return (
          url.origin === new URL(LOXO_CHECKIN_URL).origin &&
          url.pathname === "/login"
        )
      } catch {
        return false
      }
    })
  if (
    !loginPage ||
    !(await recoverCheckinBrowserLogin({
      purpose: "loxo",
      expectedUserId: account.account_info?.id,
    }))
  ) {
    return firstAttempt
  }
  return claimOnCheckInPage(account, context, request)
}
const readStatus = async (
  context: AutoCheckinProviderReadContext,
  auth?: Sub2ApiCheckInStatusAuth,
) => {
  const request = createSub2ApiCheckInReadRequest(context)
  const status = await fetchLoxoCheckInStatus(request, auth).catch(
    async (error) => {
      const site = context.account
      if (
        !site ||
        new URL(site.site_url).origin !== LOXO_CHECKIN_ORIGIN ||
        !(auth?.allowAuthenticationRecovery ?? context.forCheckInExecution) ||
        classifyAutoCheckinError(error) !==
          AUTO_CHECKIN_ERROR_CATEGORIES.AuthenticationRequired ||
        getBoundCheckInPageHandoff(request, LOXO_CHECKIN_URL) ||
        !(await recoverCheckinBrowserLogin({
          purpose: "loxo",
          expectedUserId: site.account_info?.id,
        }))
      )
        throw error
      return fetchLoxoCheckInStatus(
        { ...request, allowAccountCredentialRecovery: true },
        { ...auth, allowAuthenticationRecovery: true },
      )
    },
  )
  return {
    ...toSub2ApiCheckInStatus(status, context.observedAt),
    requiresManualVerification: status.requiresManualVerification,
  }
}

/** Continue this attempt through the shared preference, native page and reminders. */
async function continueVerification(
  account: SiteAccount,
  context: AutoCheckinProviderContext,
  request?: ApiServiceRequest,
) {
  const checkInUrl = await resolveAccountSiteRouteUrl(
    {
      baseUrl: account.site_url,
      siteType: account.site_type,
      checkIn: account.checkIn,
    },
    SITE_ROUTE_KINDS.CheckIn,
  )
  if (
    new URL(account.site_url).origin === LOXO_CHECKIN_ORIGIN &&
    checkInUrl === LOXO_CHECKIN_URL &&
    account.checkIn?.continueWhenVerificationRequired !== false &&
    !getBoundCheckInPageHandoff(request, checkInUrl) &&
    (await isBrowserRelayAvailable())
  ) {
    if (
      context.beforeRecoveredMutation &&
      !(await context.beforeRecoveredMutation())
    )
      return failedSub2ApiCheckIn(AUTO_CHECKIN_SKIP_REASON.ACCOUNT_UNAVAILABLE)
    return claimWithBrowserRecovery(
      account,
      context,
      request ?? createSub2ApiCheckInMutationRequest(account, context),
    )
  }
  if (!(await resolveVerificationContinuation(account.checkIn)))
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED,
      messageKey: getAutoCheckinSkipReasonTranslationKey(
        AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED,
      ),
      messageParams: { checkInUrl },
    }
  const handoff = getBoundCheckInPageHandoff(request, checkInUrl ?? "")
  if (handoff) return handoff
  return clickNativeCheckInPageAction(account, context, {
    selector: 'button[data-testid="check-in-button"]',
    requestIdPrefix: "loxo-checkin",
    waitForVerificationBeforeClick: true,
    request,
    readStatus: fetchLoxoCheckInStatus,
    readAwards: (status) =>
      readUsdAwards(account, status.todayReward, {
        operation: LOXO_CHECK_IN_ENDPOINT,
        field: "today_reward",
      }),
  })
}

export const loxoProvider: AutoCheckinProvider = withSub2ApiCheckInExecution({
  requiresAuthoritativeStatusBeforeMutation: true,
  getReadiness: getSub2ApiCheckInReadiness,
  getStatus: readStatus,
  async checkIn(account, context, attempt) {
    const status = context.statusProof
    if (
      status?.availability !== CHECK_IN_METHOD_AVAILABILITIES.Enabled ||
      status.today !== CHECK_IN_METHOD_TODAY_STATUSES.NotChecked ||
      typeof status.requiresManualVerification !== "boolean"
    )
      return failedSub2ApiCheckIn(AUTO_CHECKIN_SKIP_REASON.STATUS_UNAVAILABLE)
    const site = account as SiteAccount
    if (status.requiresManualVerification)
      return continueVerification(site, context, attempt?.request)
    try {
      if (
        context.beforeRecoveredMutation &&
        !(await context.beforeRecoveredMutation())
      )
        return failedSub2ApiCheckIn(
          AUTO_CHECKIN_SKIP_REASON.ACCOUNT_UNAVAILABLE,
        )
      const data = await performLoxoCheckIn(
        attempt?.request ?? createSub2ApiCheckInMutationRequest(site, context),
      )
      // The native page displays this grant as USD balance; it supplies no claim date.
      return {
        status: CHECKIN_RESULT_STATUS.SUCCESS,
        messageKey: messages.checkinSuccessful,
        awards: readUsdAwards(site, data.reward, {
          operation: LOXO_CHECK_IN_ENDPOINT,
          field: "reward",
        }),
        data,
      }
    } catch (error) {
      if (error instanceof ApiError && !error.unattributedMessage) {
        switch (error.upstreamCode) {
          case LOXO_CHECK_IN_ERROR_CODES.AlreadyDone:
            return {
              status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
              messageKey: messages.alreadyCheckedToday,
            }
          case "TURNSTILE_VERIFICATION_FAILED":
          case LOXO_CHECK_IN_ERROR_CODES.CaptchaRequired:
            return continueVerification(site, context, attempt?.request)
          case LOXO_CHECK_IN_ERROR_CODES.Disabled:
            return failedSub2ApiCheckIn(
              AUTO_CHECKIN_SKIP_REASON.METHOD_DISABLED,
            )
        }
      }
      return mapSub2ApiCheckInMutationError(error, context, site)
    }
  },
})
