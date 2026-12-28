import {
  CHECK_IN_METHOD_AVAILABILITIES,
  CHECK_IN_METHOD_STATUS_OUTCOMES,
  CHECK_IN_METHOD_TODAY_STATUSES,
} from "~/constants/checkIn"
import { RuntimeActionIds } from "~/constants/runtimeActions"
import { readAccountBrowserIdentityFromTab } from "~/services/accountBrowserSession/identityReader"
import { normalizeAccountIdentity } from "~/services/accounts/identity/accountIdentity"
import { fetchSub2ApiData } from "~/services/apiService/sub2api/account/dashboardRequest"
import { parseSub2ApiEnvelope } from "~/services/apiService/sub2api/parsing"
import { ApiError } from "~/services/apiTransport/errors"
import { fetchApi } from "~/services/apiTransport/request"
import {
  LOXO_CHECKIN_ENDPOINT,
  LOXO_CHECKIN_URL,
} from "~/services/personalSites/sites"
import { clickTurnstileWithBrowserRelay } from "~/services/protectionBypass/browserRelayTurnstile"
import type { SiteAccount } from "~/types"
import {
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
} from "~/types/autoCheckin"
import type { CheckInMethodStatus } from "~/types/checkIn"
import { TURNSTILE_PRE_TRIGGER_KINDS } from "~/types/turnstile"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { getAllTabs } from "~/utils/browser/tabs"
import { safeRandomUUID } from "~/utils/core/identifier"
import { createLogger } from "~/utils/core/logger"

import {
  AUTO_CHECKIN_ERROR_CATEGORIES,
  classifyAutoCheckinError,
  getCheckInMethodUnknownReason,
} from "../errors"
import { recoverCheckinBrowserLogin } from "./checkinBrowserLoginRecovery"
import type {
  AutoCheckinProvider,
  AutoCheckinProviderContext,
  KnownCheckInMethodStatus,
} from "./contracts"
import { detectWithStatusReadback } from "./detection"
import {
  prepareNewApiBrowserPage,
  withFocusedTab,
} from "./newApiBrowserSession"
import { AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS as messages } from "./shared"
import {
  createSub2ApiCheckInMutationRequest,
  createSub2ApiCheckInReadRequest,
  failedSub2ApiCheckIn,
  getSub2ApiCheckInReadiness,
  mapSub2ApiCheckInMutationError,
  readUsdReward,
  toSub2ApiCheckInStatus,
} from "./sub2apiShared"

const logger = createLogger("LoxoCheckIn")

interface LoxoCheckInStatus {
  enabled: boolean
  checked_in_today: boolean
  captcha_required: boolean
  today_reward?: number
}

/**
 * The deployment's own refusal codes, verified 2026-12-11:
 * a claim without a token answers `CHECK_IN_CAPTCHA_REQUIRED`, a claim with a
 * rejected token answers `TURNSTILE_VERIFICATION_FAILED`. Both mean the site
 * wants its own Turnstile widget answered. Ordinary runs use the documented
 * trusted browser click on that widget and claim only after it issues a token.
 */
const LOXO_CAPTCHA_REFUSAL_CODE = "CHECK_IN_CAPTCHA_REQUIRED"
const LOXO_TURNSTILE_REFUSAL_CODE = "TURNSTILE_VERIFICATION_FAILED"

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

type LoxoStatusResult =
  | (KnownCheckInMethodStatus & { todayRewardUsd?: number })
  | Extract<
      CheckInMethodStatus,
      { outcome: typeof CHECK_IN_METHOD_STATUS_OUTCOMES.Unknown }
    >

const getStatus: NonNullable<AutoCheckinProvider["getStatus"]> = async (
  context,
): Promise<LoxoStatusResult> => {
  const read = () =>
    fetchSub2ApiData<LoxoCheckInStatus>(
      createSub2ApiCheckInReadRequest(context),
      LOXO_CHECKIN_ENDPOINT,
      { method: "GET", cache: "no-store" },
      undefined,
      // Passive status probes stay read-only. During an actual execution the
      // shared lifecycle may only re-sync a rejected saved token with the site
      // session already signed in at this exact origin; it never logs in or
      // creates a browser session here and never rotates a valid token.
      context.forCheckInExecution === true
        ? { recoverInvalidRefreshTokenViaBrowser: true }
        : undefined,
    )
  const parseStatus = (
    status: LoxoCheckInStatus | null | undefined,
  ): LoxoStatusResult => {
    if (
      typeof status?.enabled !== "boolean" ||
      typeof status.checked_in_today !== "boolean" ||
      typeof status.captcha_required !== "boolean"
    ) {
      return {
        outcome: CHECK_IN_METHOD_STATUS_OUTCOMES.Unknown,
        reason: "invalid_response",
        attemptedAt: context.observedAt,
      }
    }
    return {
      ...toSub2ApiCheckInStatus(
        {
          enabled: status.enabled,
          checkedInToday: status.checked_in_today,
        },
        context.observedAt,
      ),
      requiresManualVerification: status.captcha_required,
      // The official readback is also the only authoritative source for the
      // day's award. Keep it for this local confirmation only.
      todayRewardUsd: status.today_reward,
    }
  }
  try {
    return parseStatus(await read())
  } catch (error) {
    // A rejected saved token is known only from a real HTTP authentication
    // failure. Network errors, timeouts and server failures are left alone.
    if (
      context.forCheckInExecution === true &&
      classifyAutoCheckinError(error) ===
        AUTO_CHECKIN_ERROR_CATEGORIES.AuthenticationRequired &&
      context.account &&
      (await recoverCheckinBrowserLogin({
        purpose: "loxo",
        expectedUserId: context.account.account_info?.id,
      }))
    ) {
      try {
        return parseStatus(await read())
      } catch (retryError) {
        return {
          outcome: CHECK_IN_METHOD_STATUS_OUTCOMES.Unknown,
          reason: getCheckInMethodUnknownReason(retryError),
          attemptedAt: context.observedAt,
        }
      }
    }
    return {
      outcome: CHECK_IN_METHOD_STATUS_OUTCOMES.Unknown,
      reason: getCheckInMethodUnknownReason(error),
      attemptedAt: context.observedAt,
    }
  }
}

/** The deployment's refusal reason, without its message text. */
const refusalCode = (error: unknown): string | undefined =>
  error instanceof ApiError ? error.upstreamCode ?? undefined : undefined

const isCaptchaRefusal = (error: unknown): boolean => {
  const code = refusalCode(error)
  return (
    code === LOXO_CAPTCHA_REFUSAL_CODE || code === LOXO_TURNSTILE_REFUSAL_CODE
  )
}

const LOXO_CHECKIN_BUTTON_SELECTOR = '[data-testid="check-in-button"]'
const LOXO_TURNSTILE_WAIT_MS = 30_000
const LOXO_CONFIRMATION_TIMEOUT_MS = 12_000
const LOXO_CONFIRMATION_INTERVAL_MS = 800

/** The normal signed-out result used by the existing OAuth recovery branch. */
function nativePageIdentityMissing() {
  return {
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
    if (error instanceof Error && error.message === "checkin_page_redirected") {
      return nativePageIdentityMissing()
    }
    throw error
  }
  try {
    const expectedUserId = normalizeAccountIdentity(account.account_info?.id)
    const allTabs = await getAllTabs()
    const candidates = expectedUserId
      ? allTabs.filter(
          (candidate): candidate is typeof candidate & { id: number } =>
            candidate.id != null &&
            candidate.url === LOXO_CHECKIN_URL &&
            candidate.incognito !== true,
        )
      : []
    if (!candidates.length) {
      return {
        status: CHECKIN_RESULT_STATUS.FAILED,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED,
        messageKey: messages.nativePageIdentityMissing,
        messageParams: { checkInUrl: LOXO_CHECKIN_URL },
      }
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
      } | null = null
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
      } | null = null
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
        if (context.mutationLifecycle)
          context.mutationLifecycle.dispatched = false
        return {
          status: CHECKIN_RESULT_STATUS.UNCERTAIN,
          reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
          messageKey: messages.nativePageStatusUnconfirmed,
          messageParams: { checkInUrl: LOXO_CHECKIN_URL },
        }
      }

      const deadline = Date.now() + LOXO_CONFIRMATION_TIMEOUT_MS
      while (Date.now() < deadline) {
        const confirmed = await getStatus({ account, observedAt: Date.now() })
        if (
          confirmed?.outcome === CHECK_IN_METHOD_STATUS_OUTCOMES.Known &&
          confirmed.today === CHECK_IN_METHOD_TODAY_STATUSES.Checked
        ) {
          const reward = readUsdReward(
            (confirmed as { todayRewardUsd?: unknown }).todayRewardUsd,
          )
          return {
            status: CHECKIN_RESULT_STATUS.SUCCESS,
            ...(reward === undefined ? {} : { reward }),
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

export const loxoProvider: AutoCheckinProvider = {
  requiresAuthoritativeStatusBeforeMutation: true,
  getReadiness: getSub2ApiCheckInReadiness,
  getStatus,
  detect: (context) => detectWithStatusReadback(context, getStatus),

  async checkIn(account, context) {
    const status = context.statusProof
    if (
      status?.availability !== CHECK_IN_METHOD_AVAILABILITIES.Enabled ||
      status.today !== CHECK_IN_METHOD_TODAY_STATUSES.NotChecked
    )
      return failedSub2ApiCheckIn(AUTO_CHECKIN_SKIP_REASON.STATUS_UNAVAILABLE)

    // A plain claim is the cheapest proof: on a deployment that stopped gating
    // check-in it succeeds without touching the widget at all.
    if (status.requiresManualVerification === false) {
      try {
        const response = await fetchApi<unknown>(
          createSub2ApiCheckInMutationRequest(account as SiteAccount, context),
          {
            endpoint: LOXO_CHECKIN_ENDPOINT,
            options: { method: "POST", body: "{}" },
          },
        )
        const result = parseSub2ApiEnvelope<Partial<LoxoCheckInStatus>>(
          response,
          LOXO_CHECKIN_ENDPOINT,
        )
        const confirmed = await getStatus({
          request: createSub2ApiCheckInMutationRequest(
            account as SiteAccount,
            context,
          ),
          observedAt: Date.now(),
        })
        if (
          confirmed?.outcome !== CHECK_IN_METHOD_STATUS_OUTCOMES.Known ||
          confirmed.today !== CHECK_IN_METHOD_TODAY_STATUSES.Checked
        )
          return {
            status: CHECKIN_RESULT_STATUS.UNCERTAIN,
            reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
          }
        return {
          status: CHECKIN_RESULT_STATUS.SUCCESS,
          reward: readUsdReward(result?.today_reward),
        }
      } catch (error) {
        if (!isCaptchaRefusal(error)) {
          return mapSub2ApiCheckInMutationError(error, context)
        }
        // The site now gates the claim after all; fall through to the widget.
      }
    }

    const firstAttempt = await claimOnCheckInPage(
      account as SiteAccount,
      context,
    )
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
    const tabs = await getAllTabs()
    const loginPage = tabs.some((tab) => {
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
    return await claimOnCheckInPage(account as SiteAccount, context)
  },
}
