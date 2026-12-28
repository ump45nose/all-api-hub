import { RuntimeActionIds } from "~/constants/runtimeActions"
import { TURNSTILE_DEFAULT_QUERY_PARAM_NAME } from "~/constants/turnstile"
import { readAccountBrowserIdentityFromTab } from "~/services/accountBrowserSession/identityReader"
import { normalizeAccountIdentity } from "~/services/accounts/identity/accountIdentity"
import type { NewApiCheckInResponse } from "~/services/apiService/newApiFamily/checkInDto"
import { openTrustedOAuthTaskTab } from "~/services/browserLogin/trustedOAuthTaskTab"
import {
  canCloseCreatedCheckInTab,
  pollNewApiBrowserCheckInStatus,
  prepareNewApiBrowserPage,
  readNewApiBrowserExecutionStatus,
  resolveNewApiBrowserSession,
  withFocusedTab,
} from "~/services/checkin/autoCheckin/providers/newApiBrowserSession"
import { resolveNativePageCheckinResult } from "~/services/checkin/autoCheckin/providers/newApiNativePage"
import {
  fetchCheckedInTodayStatus,
  resolveCheckInEndpoint,
  resolveCheckInUrl,
  resolveStandardCheckinResult,
  resolveTurnstilePreTrigger,
} from "~/services/checkin/autoCheckin/providers/newApiProtocol"
import {
  buildTurnstileAssistedParams,
  getTurnstileAssistedFetchOptions,
  type resolveTurnstileAssistedCheckinResult,
} from "~/services/checkin/autoCheckin/providers/newApiTurnstile"
import {
  AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS,
  normalizeCheckinMessage,
  readQuotaReward,
} from "~/services/checkin/autoCheckin/providers/shared"
import type { AutoCheckinProviderOutcome } from "~/services/checkin/autoCheckin/providers/types"
import {
  clickTurnstileWithBrowserRelay,
  type BrowserRelayTurnstileDiagnostic,
} from "~/services/protectionBypass/browserRelayTurnstile"
import type { ProtectionBypassExecution } from "~/services/protectionBypass/contracts"
import {
  getTrustedTaskTabId,
  registerTrustedTaskTab,
  unregisterTrustedTaskTab,
} from "~/services/protectionBypass/trustedTaskTabs"
import type { SiteAccount } from "~/types"
import {
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
} from "~/types/autoCheckin"
import type { TempWindowRequestSource } from "~/types/tempWindowFetch"
import type { TurnstileTokenWaitResult } from "~/types/turnstile"
import { normalizeRequestInitForMessage } from "~/utils/browser/requestInitMessage"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { getAllTabs, getTab, removeTab } from "~/utils/browser/tabs"
import { tempWindowTurnstileFetch } from "~/utils/browser/tempWindowFetch"
import { safeRandomUUID } from "~/utils/core/identifier"
import { createLogger } from "~/utils/core/logger"
import { joinUrl } from "~/utils/core/url"

const logger = createLogger("NewApiCheckin")
const PERSONAL_NEW_API_MESSAGE_KEYS = {
  turnstileAutomationStopped:
    "autoCheckin:providerFallback.turnstileAutomationStopped",
  turnstileActionUnconfirmed:
    "autoCheckin:providerFallback.turnstileActionUnconfirmed",
  turnstileManualRequired:
    "autoCheckin:providerFallback.turnstileManualRequired",
  turnstileBrowserRelayUnavailable:
    "autoCheckin:providerFallback.turnstileBrowserRelayUnavailable",
} as const

type CheckinResult = AutoCheckinProviderOutcome
type CheckInPageStatus = Awaited<ReturnType<typeof fetchCheckedInTodayStatus>>
type CheckInPageContext = {
  account: SiteAccount
  tempWindowRequestSource: TempWindowRequestSource
  protectionBypassExecution: ProtectionBypassExecution
}
type TurnstileAssistedCheckinParams = Parameters<
  typeof resolveTurnstileAssistedCheckinResult
>[0]
type NativePageCheckinParams = Parameters<
  typeof resolveNativePageCheckinResult
>[0]

/**
 * The signed-in check-in page, plus the account addressed from that page's
 * origin. Page-side requests (Turnstile replay, readback) use that account so
 * they stay on the same origin as the browser page.
 */
type CheckInPage = { url: string; account: SiteAccount }

const NIANHUA_LEGACY_ORIGIN = "https://newapi.makelove.cloud"
const NIANHUA_CURRENT_ORIGIN = "https://us-3.nianhuaapi.com"
const AUTHENTICATED_TURNSTILE_ORIGINS = new Set([
  "https://seekai.cc",
  "https://dash.free-ai.de5.net",
  "https://api.llm.pm",
  NIANHUA_LEGACY_ORIGIN,
  NIANHUA_CURRENT_ORIGIN,
])
/**
 * Deployments whose real check-in page is not the declared route. Verified live
 * with a signed-in session: the deployment root has no check-in card and renders
 * no Turnstile widget, so waiting there can only time out.
 */
const AUTHENTICATED_TURNSTILE_PAGE_PATHS: Readonly<Record<string, string>> = {
  "https://seekai.cc": "/profile",
  "https://dash.free-ai.de5.net": "/profile",
  "https://api.llm.pm": "/profile",
}
const AUTHENTICATED_TURNSTILE_TIMEOUT_MS = 30_000

/** Requires authenticated turnstile page. */
function requiresAuthenticatedTurnstilePage(account: SiteAccount): boolean {
  // Every New API account is checked here; a malformed URL must keep the
  // upstream provider's own error handling.
  try {
    return AUTHENTICATED_TURNSTILE_ORIGINS.has(new URL(account.site_url).origin)
  } catch {
    return false
  }
}

/** Resolve the signed-in check-in page for an authenticated Turnstile site. */
async function resolveCheckInPage(
  account: SiteAccount,
): Promise<CheckInPage | null> {
  const accountOrigin = new URL(account.site_url).origin
  const pagePath = AUTHENTICATED_TURNSTILE_PAGE_PATHS[accountOrigin]
  const url = pagePath
    ? `${accountOrigin}${pagePath}`
    : await resolveCheckInUrl(account)
  if (!url) return null
  // Verified 2026-09-28: the old New API endpoint still serves the API, but
  // its /profile page redirects to the new origin. Keep the browser page and
  // its Turnstile-assisted API request on that same exact, known origin.
  if (
    new URL(account.site_url).origin === NIANHUA_LEGACY_ORIGIN &&
    new URL(url).origin === NIANHUA_LEGACY_ORIGIN
  ) {
    return {
      url: `${NIANHUA_CURRENT_ORIGIN}/profile`,
      account: { ...account, site_url: NIANHUA_CURRENT_ORIGIN },
    }
  }
  return { url, account }
}

/** Read today's status through the page's origin with the saved credentials. */
function createPageStatusReader(
  page: CheckInPage,
  context: CheckInPageContext,
): () => Promise<CheckInPageStatus> {
  return () =>
    fetchCheckedInTodayStatus(
      page.account,
      context.tempWindowRequestSource,
      context.protectionBypassExecution,
    )
}

/**
 * Check in on the focused signed-in page. No POST is sent without a real
 * Turnstile token, and a page action that may have submitted is never repeated.
 */
async function checkInOnFocusedPage(params: {
  account: SiteAccount
  page: CheckInPage
  tabId: number
  readPageCheckInStatus: () => Promise<CheckInPageStatus>
}): Promise<CheckinResult> {
  const { account, page, tabId } = params
  const checkInUrl = page.url
  const pageOrigin = new URL(checkInUrl).origin
  const expectedUserId = normalizeAccountIdentity(account.account_info?.id)
  const browserUserId = expectedUserId
    ? await readAccountBrowserIdentityFromTab({
        tabId,
        baseUrl: checkInUrl,
        siteType: account.site_type,
        candidateUserIds: [expectedUserId],
      })
    : null
  // A modern dashboard keeps its Bearer in memory rather than localStorage.
  // Only explicitly refresh when passive identity is missing; an observed
  // different user must never be overridden by a session probe.
  const session =
    expectedUserId && browserUserId == null
      ? await resolveNewApiBrowserSession({
          tabId,
          pageUrl: checkInUrl,
          account,
          expectedUserId,
        })
      : null
  if (!expectedUserId || (browserUserId !== expectedUserId && !session)) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED,
      messageKey:
        browserUserId != null
          ? AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.nativePageIdentityMismatch
          : AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.nativePageIdentityMissing,
      messageParams: { checkInUrl },
    }
  }
  logger.info("Authenticated Turnstile identity confirmed", {
    origin: pageOrigin,
    refreshedSession: Boolean(session),
  })
  const readStatus = session?.readStatus ?? params.readPageCheckInStatus
  const initialStatus = await readStatus()
  logger.info("Authenticated Turnstile initial status", {
    origin: pageOrigin,
    statusKnown: Boolean(initialStatus),
    checkedInToday: initialStatus?.checkedInToday,
    enabled: initialStatus?.enabled,
  })
  if (initialStatus?.enabled === false) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.METHOD_DISABLED,
      messageKey: AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.checkinDisabled,
    }
  }
  if (initialStatus?.checkedInToday === true) {
    return {
      status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
      messageKey:
        AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.alreadyCheckedToday,
    }
  }
  // An authenticated status response is required before triggering a page
  // mutation. Stale saved credentials must not cause a duplicate check-in.
  if (!initialStatus || initialStatus.checkedInToday !== false) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
      messageKey:
        AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.nativePageStatusUnconfirmed,
      messageParams: { checkInUrl },
    }
  }
  const requestId = safeRandomUUID(`existing-page-turnstile-${account.id}`)
  const solverController = new AbortController()
  let relayDiagnostic: BrowserRelayTurnstileDiagnostic | undefined
  const trustedTaskTabId = getTrustedTaskTabId(tabId)
  const solverAttempt = clickTurnstileWithBrowserRelay({
    pageUrl: checkInUrl,
    signal: solverController.signal,
    timeoutMs: AUTHENTICATED_TURNSTILE_TIMEOUT_MS,
    ...(trustedTaskTabId ? { preferredTaskTabId: trustedTaskTabId } : {}),
    onDiagnostic: (event) => {
      relayDiagnostic = event
    },
  }).catch(() => "unavailable" as const)
  let tokenResponse:
    | (Partial<TurnstileTokenWaitResult> & { success?: boolean })
    | null = null
  try {
    tokenResponse = await sendTabMessageWithRetry<
      Partial<TurnstileTokenWaitResult> & { success?: boolean }
    >(
      tabId,
      {
        action: RuntimeActionIds.ContentWaitForTurnstileToken,
        requestId,
        timeoutMs: AUTHENTICATED_TURNSTILE_TIMEOUT_MS,
        preTrigger: resolveTurnstilePreTrigger(account),
      },
      { maxAttempts: 1, frameId: 0 },
    )
  } catch {
    logger.info("Authenticated Turnstile token wait failed", {
      origin: pageOrigin,
      code: "content_wait_failed",
    })
  } finally {
    solverController.abort()
  }
  const solverResult = await solverAttempt
  const token = tokenResponse?.success && tokenResponse.token?.trim()
  const actionMayHaveSubmitted =
    solverResult === "clicked" ||
    solverResult === "already_clicked" ||
    solverResult === "click_unknown" ||
    tokenResponse?.preTrigger?.clicked === true
  const pageMayHaveSubmitted = actionMayHaveSubmitted || Boolean(token)
  const diagnostic = [
    `trigger:${tokenResponse?.preTrigger?.reason ?? "not_reported"}`,
    `relay:${relayDiagnostic ? `${relayDiagnostic.stage}/${relayDiagnostic.code}` : solverResult}`,
    `token:${tokenResponse?.success ? tokenResponse.status ?? (token ? "token_obtained" : "missing") : "wait_failed"}`,
  ].join("; ")
  logger.info("Authenticated Turnstile attempt completed", {
    origin: pageOrigin,
    solverResult,
    stage: relayDiagnostic?.stage,
    code: relayDiagnostic?.code,
    trigger: tokenResponse?.preTrigger?.reason ?? "not_reported",
    tokenObtained: Boolean(token),
  })

  // The site's own button may already have submitted the check-in while the
  // widget was being solved. Confirm that before considering a second POST.
  if (
    pageMayHaveSubmitted
      ? await pollNewApiBrowserCheckInStatus(readStatus)
      : (await readStatus())?.checkedInToday === true
  ) {
    return {
      status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
      messageKey:
        AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.alreadyCheckedToday,
    }
  }

  // The page button may have submitted the token itself. A CDP click is a
  // mutation trigger, so never send a second POST after an unconfirmed click.
  if (actionMayHaveSubmitted) {
    return {
      status: CHECKIN_RESULT_STATUS.UNCERTAIN,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
      messageKey: PERSONAL_NEW_API_MESSAGE_KEYS.turnstileActionUnconfirmed,
      messageParams: { checkInUrl, diagnostic },
    }
  }

  if (!token) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED,
      messageKey:
        solverResult === "unavailable"
          ? PERSONAL_NEW_API_MESSAGE_KEYS.turnstileBrowserRelayUnavailable
          : PERSONAL_NEW_API_MESSAGE_KEYS.turnstileAutomationStopped,
      messageParams: { checkInUrl, diagnostic },
    }
  }

  const fetchUrl = new URL(
    joinUrl(page.account.site_url, resolveCheckInEndpoint(account)),
  )
  fetchUrl.searchParams.set(TURNSTILE_DEFAULT_QUERY_PARAM_NAME, token)
  const fetchOptions = getTurnstileAssistedFetchOptions(account)
  const response = await sendTabMessageWithRetry<{
    success?: boolean
    data?: NewApiCheckInResponse
    error?: string
  }>(
    tabId,
    {
      action: RuntimeActionIds.ContentPerformTempWindowFetch,
      requestId,
      expectedOrigin: pageOrigin,
      fetchUrl: fetchUrl.toString(),
      fetchOptions: normalizeRequestInitForMessage({
        ...fetchOptions,
        ...(session
          ? {
              credentials: session.fetchOptions.credentials,
              headers: {
                ...fetchOptions.headers,
                ...session.fetchOptions.headers,
              },
            }
          : {}),
      }),
      responseType: "json",
    },
    { maxAttempts: 1, frameId: 0 },
  )

  if (await pollNewApiBrowserCheckInStatus(readStatus)) {
    return (
      resolveStandardCheckinResult({ payload: response?.data }) ?? {
        status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
        messageKey:
          AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.alreadyCheckedToday,
      }
    )
  }
  return {
    status: CHECKIN_RESULT_STATUS.UNCERTAIN,
    reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
    messageKey:
      AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.nativePageStatusUnconfirmed,
    messageParams: { checkInUrl },
    rawMessage: response?.error || undefined,
  }
}

/**
 * Use an already open signed-in page first, and leave it open if a human
 * challenge still needs completion. Returns `null` when no such page is open.
 */
async function tryExistingAuthenticatedPageCheckin(params: {
  account: SiteAccount
  page: CheckInPage
  readPageCheckInStatus: () => Promise<CheckInPageStatus>
}): Promise<CheckinResult | null> {
  const pageOrigin = new URL(params.page.url).origin
  const tabs = await getAllTabs()
  const candidates = tabs.filter((candidate) => {
    if (candidate.id == null || candidate.incognito === true || !candidate.url)
      return false
    try {
      const url = new URL(candidate.url)
      return url.origin === pageOrigin && url.pathname === "/profile"
    } catch {
      return false
    }
  })
  // The attached task page prepared by this execution is preferred so the
  // later trusted verification click addresses that exact tab. Never reuse a
  // user tab when our own attached page exists.
  const tab =
    candidates.find(
      (candidate) =>
        candidate.id != null && getTrustedTaskTabId(candidate.id) != null,
    ) ?? candidates[0]
  if (tab?.id == null) return null
  const tabId = tab.id
  return await withFocusedTab(tab, tabs, () =>
    checkInOnFocusedPage({ ...params, tabId }),
  )
}

/** Runs before the direct POST so an open signed-in page is used first. */
async function checkInOnExistingPage(
  context: CheckInPageContext,
): Promise<CheckinResult | null> {
  const page = await resolveCheckInPage(context.account)
  return page
    ? await tryExistingAuthenticatedPageCheckin({
        account: context.account,
        page,
        readPageCheckInStatus: createPageStatusReader(page, context),
      })
    : null
}

/**
 * A failed direct POST proves the deployment requires Turnstile. These pages
 * render the widget only for the signed-in account, so the temp window stays
 * in the regular profile and verifies that account before any pre-trigger.
 * A replayed result counts only when a real token was obtained and readback
 * confirms it; a token without confirmation stays uncertain.
 */
async function resolveAuthenticatedTurnstileCheckinResult(
  params: TurnstileAssistedCheckinParams,
): Promise<CheckinResult> {
  const page = await resolveCheckInPage(params.account)
  if (!page) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_PAGE_UNAVAILABLE,
      messageKey: AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.checkinFailed,
      rawMessage: params.responseMessage,
    }
  }
  const checkInUrl = page.url
  const readPageCheckInStatus = createPageStatusReader(page, params)
  const existingPageResult = await tryExistingAuthenticatedPageCheckin({
    account: params.account,
    page,
    readPageCheckInStatus,
  })
  if (existingPageResult) return existingPageResult

  const assisted = await tempWindowTurnstileFetch({
    ...buildTurnstileAssistedParams(
      page.account,
      checkInUrl,
      params.tempWindowRequestSource,
      params.protectionBypassExecution,
    ),
    turnstileTimeoutMs: AUTHENTICATED_TURNSTILE_TIMEOUT_MS,
    // Keep authenticated challenge pages renderable for automatic validation.
    suppressMinimize: true,
    siteType: params.account.site_type,
    expectedUserId: String(params.account.account_info.id),
  })
  if (!assisted) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_PAGE_UNAVAILABLE,
      messageKey: AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.checkinFailed,
      rawMessage: params.responseMessage,
    }
  }

  const identityStatus = assisted.turnstile?.identityStatus
  if (
    identityStatus === "missing" ||
    identityStatus === "mismatch" ||
    (assisted.success && identityStatus !== "verified")
  ) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED,
      messageKey:
        identityStatus === "mismatch"
          ? AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.nativePageIdentityMismatch
          : AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.nativePageIdentityMissing,
      messageParams: { checkInUrl },
    }
  }

  const tokenObtained = assisted.turnstile?.status === "token_obtained"
  const payload = assisted.success
    ? (assisted.data as NewApiCheckInResponse | undefined)
    : undefined
  const payloadMessage = normalizeCheckinMessage(payload?.message)
  const data = assisted.success ? payload : assisted
  const tokenResult = tokenObtained
    ? resolveStandardCheckinResult({ payload, message: payloadMessage })
    : null
  const observed = await readPageCheckInStatus()
  if (observed?.checkedInToday === true) {
    return (
      tokenResult ?? {
        status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
        messageKey:
          AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.alreadyCheckedToday,
        reward: readQuotaReward(observed.todayQuotaAwarded),
        data,
      }
    )
  }
  if (tokenObtained) {
    return {
      status: CHECKIN_RESULT_STATUS.UNCERTAIN,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
      messageKey:
        AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.nativePageStatusUnconfirmed,
      messageParams: { checkInUrl },
      data,
    }
  }
  return {
    status: CHECKIN_RESULT_STATUS.FAILED,
    messageKey: PERSONAL_NEW_API_MESSAGE_KEYS.turnstileManualRequired,
    messageParams: { checkInUrl },
    rawMessage:
      (assisted.success
        ? params.responseMessage || payloadMessage
        : assisted.error || params.responseMessage) || undefined,
    reasonCode: AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED,
    data,
  }
}

/** Upstream native page check-in, kept on the signed-in page's origin. */
async function resolveCheckInPageNativeCheckinResult(
  params: NativePageCheckinParams,
): Promise<CheckinResult> {
  const page = await resolveCheckInPage(params.account)
  return await resolveNativePageCheckinResult(
    page ? { ...params, account: page.account, checkInUrl: page.url } : params,
  )
}

/** Check-in steps newApi.ts replaces for SEEKAI and Nianhua accounts. */
export function getPersonalNewApiCheckIn(account: SiteAccount): {
  checkInOnExistingPage?: typeof checkInOnExistingPage
  resolveTurnstileAssisted?: typeof resolveTurnstileAssistedCheckinResult
  resolveNativePage?: typeof resolveNativePageCheckinResult
} {
  return requiresAuthenticatedTurnstilePage(account)
    ? {
        checkInOnExistingPage,
        resolveTurnstileAssisted: resolveAuthenticatedTurnstileCheckinResult,
        resolveNativePage: resolveCheckInPageNativeCheckinResult,
      }
    : {}
}

/**
 * Fuli needs trusted verification on its ordinary signed-in profile page.
 * Prepare that page as our own attached task tab when Relay is available so
 * the existing status checks, native click and trusted challenge helper all
 * work on the same page. Other projects keep their original page lifecycle.
 */
async function prepareFuliTrustedExecution(account: SiteAccount) {
  const page = await resolveCheckInPage(account)
  if (!page) return undefined
  const origin = new URL(page.url).origin
  if (origin !== "https://dash.free-ai.de5.net") return undefined
  const requestId = safeRandomUUID("fuli-checkin-task")
  const trusted = await openTrustedOAuthTaskTab(
    origin,
    page.url.slice(origin.length) || "/",
    requestId,
  )
  if (!trusted) return undefined
  registerTrustedTaskTab(trusted.tabId, trusted.publicTabId)
  let released = false
  const release = async () => {
    if (released) return
    released = true
    try {
      const current = await getTab(trusted.tabId).catch(() => null)
      if (current && canCloseCreatedCheckInTab(current, origin)) {
        await removeTab(trusted.tabId).catch(() => undefined)
      }
    } finally {
      unregisterTrustedTaskTab(trusted.tabId)
    }
  }
  try {
    // Let the known-origin initial document settle. The auth layer validates
    // identity again and may reload or restore login through our task tab.
    const deadline = Date.now() + 12_000
    while (Date.now() < deadline) {
      const current = await getTab(trusted.tabId)
      if (current.status === "complete") break
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    return { release }
  } catch {
    await release()
    return undefined
  }
}

/** Keep the signed-in page open for the whole scheduled execution. */
export async function preparePersonalNewApiExecution(account: SiteAccount) {
  if (!requiresAuthenticatedTurnstilePage(account)) return undefined
  if (new URL(account.site_url).origin === "https://dash.free-ai.de5.net") {
    // A Relay-attached inactive task page is available for verification. If
    // Relay is unavailable, keep the original regular-page behavior below.
    const prepared = await prepareFuliTrustedExecution(account).catch(
      () => undefined,
    )
    if (prepared) return prepared
  }
  const page = await resolveCheckInPage(account)
  return page ? await prepareNewApiBrowserPage(page.url) : undefined
}

/**
 * Status proof from the signed-in page, only during an actual execution.
 * Passive discovery/refresh must not activate tabs or refresh credentials.
 */
export async function readPersonalNewApiExecutionStatus(
  account: SiteAccount | undefined,
  forCheckInExecution: boolean | undefined,
) {
  if (
    !account ||
    !forCheckInExecution ||
    !requiresAuthenticatedTurnstilePage(account)
  )
    return undefined
  const page = await resolveCheckInPage(account)
  return page
    ? await readNewApiBrowserExecutionStatus(account, page.url)
    : undefined
}
