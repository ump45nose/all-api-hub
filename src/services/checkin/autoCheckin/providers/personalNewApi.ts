import {
  CHECK_IN_METHOD_AVAILABILITIES,
  CHECK_IN_METHOD_STATUS_EVIDENCE_SOURCES,
  CHECK_IN_METHOD_STATUS_OUTCOMES,
  CHECK_IN_METHOD_TODAY_STATUSES,
  CHECK_IN_METHOD_UNKNOWN_REASON_CODES,
  CHECK_IN_PROVIDER_READINESS_REASONS,
} from "~/constants/checkIn"
import { RuntimeActionIds } from "~/constants/runtimeActions"
import {
  TURNSTILE_DEFAULT_QUERY_PARAM_NAME,
  TURNSTILE_DEFAULT_WAIT_TIMEOUT_MS,
} from "~/constants/turnstile"
import { readAccountBrowserIdentityFromTab } from "~/services/accountBrowserSession/identityReader"
import { normalizeAccountIdentity } from "~/services/accounts/identity/accountIdentity"
import {
  resolveAccountSiteRouteUrl,
  SITE_ROUTE_KINDS,
} from "~/services/accounts/utils/siteRouteResolver"
import type {
  NewApiCheckInRecord,
  NewApiCheckInResponse,
  NewApiCheckInStatus,
} from "~/services/apiService/newApiFamily/checkInDto"
import { fetchSupportCheckIn } from "~/services/apiService/newApiFamily/default/accountBootstrap"
import { newApiFamilyRequests } from "~/services/apiService/newApiFamily/request"
import { buildCompatUserIdHeaders } from "~/services/apiTransport/compatHeaders"
import { REQUEST_CONFIG } from "~/services/apiTransport/constant"
import { API_ERROR_CODES, ApiError } from "~/services/apiTransport/errors"
import type { ApiServiceRequest } from "~/services/apiTransport/type"
import { getCheckInMethodUnknownReason } from "~/services/checkin/autoCheckin/errors"
import type {
  AutoCheckinProvider,
  AutoCheckinProviderContext,
} from "~/services/checkin/autoCheckin/providers/contracts"
import { detectWithStatusReadback } from "~/services/checkin/autoCheckin/providers/detection"
import {
  pollNewApiBrowserCheckInStatus,
  prepareNewApiBrowserPage,
  readNewApiBrowserExecutionStatus,
  resolveNewApiBrowserSession,
} from "~/services/checkin/autoCheckin/providers/newApiBrowserSession"
import {
  AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS,
  AUTO_CHECKIN_USER_CHECKIN_ENDPOINT,
  getEffectiveAuthType,
  isAlreadyCheckedMessage,
  isPermissionFailureMessage,
  normalizeCheckinMessage,
  resolveProviderErrorResult,
} from "~/services/checkin/autoCheckin/providers/shared"
import type { AutoCheckinProviderOutcome } from "~/services/checkin/autoCheckin/providers/types"
import {
  clickTurnstileWithBrowserRelay,
  type BrowserRelayTurnstileDiagnostic,
} from "~/services/protectionBypass/browserRelayTurnstile"
import type { ProtectionBypassExecution } from "~/services/protectionBypass/contracts"
import type { SiteAccount } from "~/types"
import { AuthTypeEnum } from "~/types"
import {
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
  type AutoCheckinSkipReason,
} from "~/types/autoCheckin"
import type {
  TempWindowCheckinPageAction,
  TempWindowRequestSource,
  TempWindowTurnstileFetch,
} from "~/types/tempWindowFetch"
import type {
  TurnstilePreTrigger,
  TurnstileTokenWaitResult,
} from "~/types/turnstile"
import { normalizeRequestInitForMessage } from "~/utils/browser/requestInitMessage"
import { isAllowedIncognitoAccess } from "~/utils/browser/runtime"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { focusTab, getAllTabs, updateTab } from "~/utils/browser/tabs"
import {
  tempWindowTriggerCheckinPageAction,
  tempWindowTurnstileFetch,
} from "~/utils/browser/tempWindowFetch"
import { normalizeTempWindowRequestSource } from "~/utils/browser/tempWindowRequestSource"
import { getAllWindows, updateWindow } from "~/utils/browser/windows"
import { formatLocalMonthKey } from "~/utils/core/dayKey"
import { safeRandomUUID } from "~/utils/core/identifier"
import { createLogger } from "~/utils/core/logger"
import { joinUrl } from "~/utils/core/url"

const logger = createLogger("NewApiCheckin")
const NEW_API_MESSAGE_KEYS = {
  turnstileAutomationStopped:
    "autoCheckin:providerFallback.turnstileAutomationStopped",
  turnstileActionUnconfirmed:
    "autoCheckin:providerFallback.turnstileActionUnconfirmed",
  turnstileManualRequired:
    "autoCheckin:providerFallback.turnstileManualRequired",
  turnstileBrowserRelayUnavailable:
    "autoCheckin:providerFallback.turnstileBrowserRelayUnavailable",
  turnstileIncognitoAccessRequired:
    "autoCheckin:providerFallback.turnstileIncognitoAccessRequired",
  nativePageIdentityMissing:
    "autoCheckin:providerFallback.nativePageIdentityMissing",
  nativePageIdentityMismatch:
    "autoCheckin:providerFallback.nativePageIdentityMismatch",
  nativePageTargetNotFound:
    "autoCheckin:providerFallback.nativePageTargetNotFound",
  nativePageTriggerFailed:
    "autoCheckin:providerFallback.nativePageTriggerFailed",
  nativePageStatusUnconfirmed:
    "autoCheckin:providerFallback.nativePageStatusUnconfirmed",
} as const

/**
 * Provider result that the scheduler/UI understands.
 *
 * - `messageKey` should be an i18n key (e.g. `autoCheckin:providerFallback.*`).
 * - `rawMessage` is kept when the backend returns a human readable message.
 */
type CheckinResult = AutoCheckinProviderOutcome

/** Build the authenticated request shared by New API check-in operations. */
function createCheckInRequest(
  account: SiteAccount,
  tempWindowRequestSource?: TempWindowRequestSource,
  protectionBypassExecution?: ProtectionBypassExecution,
  mutationLifecycle?: AutoCheckinProviderContext["mutationLifecycle"],
): ApiServiceRequest {
  return {
    baseUrl: account.site_url,
    accountId: account.id,
    cookieAuthSessionCookie: account.cookieAuth?.sessionCookie,
    auth: {
      authType: getEffectiveAuthType(account),
      userId: account.account_info.id,
      accessToken: account.account_info.access_token,
    },
    tempWindowRequestSource,
    protectionBypassExecution,
    ...(mutationLifecycle ? { observer: mutationLifecycle } : {}),
  }
}

/** Read the canonical public site flag instead of matching backend copy. */
async function isCheckInDisabled(
  request: ApiServiceRequest,
  signal?: AbortSignal,
): Promise<boolean> {
  return (await fetchSupportCheckIn(request, signal)) === false
}

/**
 * daily check-in endpoint.
 *
 * - GET: fetch current day's check-in status.
 * - POST: perform check-in.
 */
const ENDPOINT = AUTO_CHECKIN_USER_CHECKIN_ENDPOINT
const TURNSTILE_ASSIST_TIMEOUT_MS = TURNSTILE_DEFAULT_WAIT_TIMEOUT_MS
const NATIVE_PAGE_STATUS_POLL_TIMEOUT_MS = 8_000
const NATIVE_PAGE_STATUS_POLL_INTERVAL_MS = 1_000

// New API exposes GET /api/user/checkin for readback and POST for mutation.
// Its official UI treats the public /api/status checkin_enabled flag as the
// availability contract, while check-in failures are HTTP 200 message-only
// responses whose localized text is not stable enough for state detection:
// https://github.com/QuantumNous/new-api/blob/2d8e50bf36e94200b809dfb39e73624ec48b1e23/controller/misc.go
// https://github.com/QuantumNous/new-api/blob/2d8e50bf36e94200b809dfb39e73624ec48b1e23/controller/checkin.go
// https://github.com/QuantumNous/new-api/blob/2d8e50bf36e94200b809dfb39e73624ec48b1e23/common/gin.go

/**
 * Determine whether a check-in failure message indicates Turnstile verification is required.
 */
function isTurnstileRequiredMessage(message: string): boolean {
  const normalized = message.toLowerCase()
  if (!normalized.includes("turnstile")) return false

  return (
    normalized.includes("token") ||
    normalized.includes("verify") ||
    normalized.includes("invalid") ||
    normalized.includes("failed") ||
    message.includes("校验") ||
    message.includes("为空") ||
    message.includes("失败")
  )
}

/**
 * Detect messages that belong to the Turnstile/manual-verification path.
 */
function isTurnstileRelatedMessage(message: string): boolean {
  return message.toLowerCase().includes("turnstile")
}

/**
 * Extract a numeric HTTP status code from provider errors when present.
 */
function getErrorStatusCode(error: unknown): number | null {
  if (!error || typeof error !== "object") return null
  const record = error as Record<string, unknown>
  return typeof record.statusCode === "number" ? record.statusCode : null
}

/**
 * Detect failures where the check-in endpoint itself is unavailable.
 */
function isEndpointUnsupportedFailure(params: {
  message: string
  error?: unknown
}): boolean {
  const statusCode = getErrorStatusCode(params.error)
  if (statusCode === 404 || statusCode === 405) return true

  const normalized = params.message.toLowerCase()
  return (
    normalized.includes("404") ||
    normalized.includes("method not allowed") ||
    normalized.includes("not found") ||
    normalized.includes("unsupported") ||
    normalized.includes("not supported") ||
    params.message.includes("不支持")
  )
}

/**
 * Detect authentication and permission failures that page clicking should not mask.
 */
function isAuthOrPermissionFailureMessage(message: string): boolean {
  const normalized = message.toLowerCase()
  return (
    normalized.includes("unauthorized") ||
    normalized.includes("unauthenticated") ||
    normalized.includes("authentication") ||
    normalized.includes("authenticate") ||
    normalized.includes("forbidden") ||
    normalized.includes("permission") ||
    normalized.includes("auth required") ||
    normalized.includes("invalid auth") ||
    normalized.includes("not logged") ||
    normalized.includes("login required") ||
    message.includes("未登录") ||
    message.includes("无权限") ||
    message.includes("权限")
  )
}

/**
 * Detect rate-limit failures where retrying through a page would add noise.
 */
function isRateLimitedMessage(message: string): boolean {
  const normalized = message.toLowerCase()
  return (
    normalized.includes("429") ||
    normalized.includes("rate limit") ||
    normalized.includes("too many requests") ||
    normalized.includes("throttle") ||
    message.includes("频率") ||
    message.includes("限流") ||
    message.includes("请求过于频繁")
  )
}

/**
 * Detect direct check-in failures that should keep their original API result.
 */
function isNativePageFallbackBlockedFailure(params: {
  message: string
  error?: unknown
}): boolean {
  return (
    isAlreadyCheckedMessage(params.message) ||
    isTurnstileRelatedMessage(params.message) ||
    isEndpointUnsupportedFailure(params) ||
    isAuthOrPermissionFailureMessage(params.message) ||
    isRateLimitedMessage(params.message)
  )
}

/**
 * Decide whether a failed direct check-in should retry through the native page.
 */
function shouldAttemptNativePageCheckinFallback(params: {
  success: boolean
  message: string
  error?: unknown
}): boolean {
  return (
    !params.success &&
    !!params.message &&
    !isNativePageFallbackBlockedFailure(params)
  )
}

/**
 * Resolve a user-openable URL for manual Turnstile verification.
 */
const NIANHUA_LEGACY_ORIGIN = "https://newapi.makelove.cloud"
const NIANHUA_CURRENT_ORIGIN = "https://us-3.nianhuaapi.com"
const SEEKAI_ORIGIN = "https://seekai.cc"

/** Resolve check in url. */
async function resolveCheckInUrl(account: SiteAccount): Promise<string | null> {
  const url = await resolveAccountSiteRouteUrl(
    { baseUrl: account.site_url, siteType: account.site_type },
    SITE_ROUTE_KINDS.CheckIn,
  )
  if (!url) return null
  // Verified 2026-09-28: the old New API endpoint still serves the API, but
  // its /profile page redirects to the new origin. Keep the browser page and
  // its Turnstile-assisted API request on that same exact, known origin.
  if (
    new URL(account.site_url).origin === NIANHUA_LEGACY_ORIGIN &&
    new URL(url).origin === NIANHUA_LEGACY_ORIGIN
  ) {
    return `${NIANHUA_CURRENT_ORIGIN}/profile`
  }
  return url
}

/** Get check in page request base url. */
function getCheckInPageRequestBaseUrl(
  account: SiteAccount,
  checkInUrl: string,
): string {
  return new URL(account.site_url).origin === NIANHUA_LEGACY_ORIGIN &&
    new URL(checkInUrl).origin === NIANHUA_CURRENT_ORIGIN
    ? NIANHUA_CURRENT_ORIGIN
    : account.site_url
}

/** Requires authenticated turnstile page. */
export function requiresAuthenticatedTurnstilePage(
  account: SiteAccount,
): boolean {
  const origin = new URL(account.site_url).origin
  return (
    origin === SEEKAI_ORIGIN ||
    origin === NIANHUA_LEGACY_ORIGIN ||
    origin === NIANHUA_CURRENT_ORIGIN
  )
}

/**
 * Normalize a New-API check-in payload into the provider result for the common
 * success/already-checked outcomes.
 *
 * Returns `null` when the payload doesn't match those outcomes so the caller
 * can fall back to Turnstile/manual-required handling.
 */
function resolveStandardCheckinResult(params: {
  payload: NewApiCheckInResponse | undefined
  message?: string
}): CheckinResult | null {
  const payload = params.payload
  if (!payload) return null

  const message = params.message ?? normalizeCheckinMessage(payload.message)

  if (message && isAlreadyCheckedMessage(message) && !payload.success) {
    return {
      status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
      rawMessage: message || undefined,
      data: payload.data,
    }
  }

  if (payload.success) {
    return {
      status: CHECKIN_RESULT_STATUS.SUCCESS,
      rawMessage: message || undefined,
      messageKey: message
        ? undefined
        : AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.checkinSuccessful,
      data: payload.data ?? undefined,
    }
  }

  return null
}

/**
 * Defensive verification: resolve whether the user is already checked in today.
 *
 * Some deployments only render Turnstile after clicking a "check-in" button.
 * That click can also advance the server-side check-in flow, so we confirm the
 * actual status when the Turnstile-assisted attempt cannot obtain a token.
 */
async function fetchCheckedInTodayStatus(
  account: SiteAccount | undefined,
  tempWindowRequestSource?: TempWindowRequestSource,
  protectionBypassExecution?: ProtectionBypassExecution,
  throwOnUnsupported = false,
  signal?: AbortSignal,
  strictResponse = false,
  existingRequest?: ApiServiceRequest,
): Promise<
  | {
      checkedInToday?: boolean
      enabled: boolean
    }
  | undefined
> {
  const currentMonth = formatLocalMonthKey()
  const request =
    existingRequest ??
    (account
      ? createCheckInRequest(
          account,
          tempWindowRequestSource,
          protectionBypassExecution,
        )
      : undefined)
  if (!request) return undefined

  try {
    const checkInData = await newApiFamilyRequests.data<NewApiCheckInStatus>(
      request,
      {
        endpoint: `${ENDPOINT}?month=${currentMonth}`,
        ...(signal ? { options: { signal } } : {}),
      },
    )

    if (
      typeof checkInData?.stats?.checked_in_today === "boolean" &&
      (!strictResponse || typeof checkInData?.enabled === "boolean")
    ) {
      return {
        enabled: checkInData.enabled !== false,
        checkedInToday: checkInData.stats.checked_in_today,
      }
    }

    return !signal?.aborted && (await isCheckInDisabled(request, signal))
      ? { enabled: false }
      : undefined
  } catch (error) {
    if (!signal?.aborted && (await isCheckInDisabled(request, signal))) {
      return { enabled: false }
    }
    if (strictResponse) throw error
    if (
      throwOnUnsupported &&
      error instanceof ApiError &&
      (error.statusCode === 404 || error.statusCode === 405)
    ) {
      throw error
    }
    if (
      error instanceof ApiError &&
      (error.statusCode === 404 || error.statusCode === 500)
    ) {
      return undefined
    }

    return undefined
  }
}

/**
 * Poll the server-side check-in status after a native page click.
 */
async function pollCheckedInTodayStatus(
  account: SiteAccount,
  tempWindowRequestSource: TempWindowRequestSource,
  protectionBypassExecution: ProtectionBypassExecution,
  checkInUrl: string,
): Promise<boolean | undefined> {
  const deadline = Date.now() + NATIVE_PAGE_STATUS_POLL_TIMEOUT_MS
  let lastStatus: boolean | undefined
  const request = {
    ...createCheckInRequest(
      account,
      tempWindowRequestSource,
      protectionBypassExecution,
    ),
    baseUrl: getCheckInPageRequestBaseUrl(account, checkInUrl),
  }

  while (Date.now() <= deadline) {
    lastStatus = (
      await fetchCheckedInTodayStatus(
        account,
        tempWindowRequestSource,
        protectionBypassExecution,
        false,
        undefined,
        false,
        request,
      )
    )?.checkedInToday
    if (lastStatus === true) return true

    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) break

    await new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.min(NATIVE_PAGE_STATUS_POLL_INTERVAL_MS, remainingMs),
      ),
    )
  }

  return lastStatus
}

/**
 * Resolve the Turnstile widget pre-trigger configuration for this account.
 *
 * This is an advanced escape hatch for sites that only render Turnstile after a
 * user action (e.g. clicking a "check-in" button).
 */
function resolveTurnstilePreTrigger(account: SiteAccount): TurnstilePreTrigger {
  return (
    account.checkIn?.customCheckIn?.turnstilePreTrigger ?? {
      kind: "checkinButton",
    }
  )
}

/**
 * Fetch options used for the Turnstile-assisted POST /api/user/checkin replay.
 */
function getTurnstileAssistedFetchOptions(account: SiteAccount): RequestInit {
  const authType = getEffectiveAuthType(account)

  const userIdHeaders = buildCompatUserIdHeaders(account.account_info?.id)

  const headers: Record<string, string> = {
    "Content-Type": REQUEST_CONFIG.HEADERS.CONTENT_TYPE,
    Pragma: REQUEST_CONFIG.HEADERS.PRAGMA,
    ...userIdHeaders,
  }

  const accessToken = account.account_info?.access_token
  if (accessToken) {
    headers["Authorization"] = `Bearer ${accessToken}`
  }

  return {
    method: "POST",
    body: "{}",
    headers,
    credentials: authType === AuthTypeEnum.Cookie ? "include" : "omit",
  }
}

/**
 * When the initial check-in attempt indicates Turnstile verification is required,
 */
function buildTurnstileAssistedParams(
  account: SiteAccount,
  checkInUrl: string,
  tempWindowRequestSource: TempWindowRequestSource,
  protectionBypassExecution: ProtectionBypassExecution,
) {
  const requestBaseUrl = getCheckInPageRequestBaseUrl(account, checkInUrl)
  const fetchUrl = joinUrl(requestBaseUrl, ENDPOINT)

  return {
    originUrl: requestBaseUrl,
    pageUrl: checkInUrl,
    fetchUrl,
    fetchOptions: getTurnstileAssistedFetchOptions(account),
    responseType: "json",
    accountId: account.id,
    authType: getEffectiveAuthType(account),
    cookieAuthSessionCookie: account.cookieAuth?.sessionCookie,
    turnstileTimeoutMs: requiresAuthenticatedTurnstilePage(account)
      ? 30_000
      : TURNSTILE_ASSIST_TIMEOUT_MS,
    // Keep authenticated challenge pages renderable for automatic validation.
    suppressMinimize: requiresAuthenticatedTurnstilePage(account),
    turnstilePreTrigger: resolveTurnstilePreTrigger(account),
    ...(requiresAuthenticatedTurnstilePage(account)
      ? {
          siteType: account.site_type,
          expectedUserId: String(account.account_info.id),
        }
      : {}),
    tempWindowRequestSource,
    protectionBypassExecution,
  } as const
}

/**
 * When the Turnstile-assisted check-in attempt fails due to missing token and no
 */
async function maybeRetryTurnstileInIncognito(params: {
  assisted: TempWindowTurnstileFetch
  assistedParams: ReturnType<typeof buildTurnstileAssistedParams>
  checkInUrl: string
}): Promise<CheckinResult | null> {
  const incognitoAllowed = await isAllowedIncognitoAccess()
  if (incognitoAllowed === false) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED,
      messageKey: NEW_API_MESSAGE_KEYS.turnstileIncognitoAccessRequired,
      messageParams: { checkInUrl: params.checkInUrl },
      data: params.assisted ?? undefined,
    }
  }

  const incognitoAssisted = await tempWindowTurnstileFetch({
    ...params.assistedParams,
    useIncognito: true,
  })

  if (
    !incognitoAssisted.success ||
    incognitoAssisted.turnstile?.status !== "token_obtained"
  ) {
    return null
  }

  const incognitoPayload = incognitoAssisted.data as
    | NewApiCheckInResponse
    | undefined
  const incognitoMessage = normalizeCheckinMessage(incognitoPayload?.message)

  return (
    resolveStandardCheckinResult({
      payload: incognitoPayload,
      message: incognitoMessage,
    }) ?? null
  )
}

type TurnstileAssistedAttempt = {
  assisted: TempWindowTurnstileFetch | null
  usedIncognito: boolean
  incognitoAllowed: boolean | null
}

/**
 * Map native page trigger failures to provider-facing fallback keys.
 */
function resolveNativePageFailureResult(params: {
  action: TempWindowCheckinPageAction
  checkInUrl: string
}): CheckinResult {
  const identityReasonCode =
    params.action.reason === "identity_missing" ||
    params.action.reason === "identity_mismatch"
      ? AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED
      : null
  const base = {
    status: CHECKIN_RESULT_STATUS.FAILED,
    reasonCode:
      identityReasonCode ?? AUTO_CHECKIN_SKIP_REASON.CHECKIN_PAGE_UNAVAILABLE,
    messageParams: { checkInUrl: params.checkInUrl },
    rawMessage: params.action.error || undefined,
    data: params.action,
  } satisfies Partial<CheckinResult>

  if (params.action.reason === "identity_missing") {
    return {
      ...base,
      messageKey: NEW_API_MESSAGE_KEYS.nativePageIdentityMissing,
    } as CheckinResult
  }

  if (params.action.reason === "identity_mismatch") {
    return {
      ...base,
      messageKey: NEW_API_MESSAGE_KEYS.nativePageIdentityMismatch,
    } as CheckinResult
  }

  if (params.action.reason === "target_not_found") {
    return {
      ...base,
      messageKey: NEW_API_MESSAGE_KEYS.nativePageTargetNotFound,
    } as CheckinResult
  }

  if (params.action.reason === "throttled") {
    return {
      ...base,
      messageKey: NEW_API_MESSAGE_KEYS.nativePageTriggerFailed,
    } as CheckinResult
  }

  return {
    ...base,
    messageKey: NEW_API_MESSAGE_KEYS.nativePageTriggerFailed,
  } as CheckinResult
}

/**
 * Execute the site page's native check-in action and confirm it server-side.
 */
async function resolveNativePageCheckinResult(params: {
  account: SiteAccount
  responseMessage: string
  tempWindowRequestSource: TempWindowRequestSource
  protectionBypassExecution: ProtectionBypassExecution
}): Promise<CheckinResult> {
  const checkInUrl = await resolveCheckInUrl(params.account)
  if (!checkInUrl) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_PAGE_UNAVAILABLE,
      messageKey: AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.checkinFailed,
      rawMessage: params.responseMessage,
    }
  }
  const expectedUserId = normalizeAccountIdentity(
    params.account.account_info?.id,
  )

  if (!expectedUserId) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED,
      messageKey: NEW_API_MESSAGE_KEYS.nativePageIdentityMissing,
      messageParams: { checkInUrl },
    }
  }

  let action: TempWindowCheckinPageAction
  try {
    action = await tempWindowTriggerCheckinPageAction({
      originUrl: getCheckInPageRequestBaseUrl(params.account, checkInUrl),
      pageUrl: checkInUrl,
      requestId: safeRandomUUID(`native-checkin-${params.account.id}`),
      accountId: params.account.id,
      authType: getEffectiveAuthType(params.account),
      cookieAuthSessionCookie: params.account.cookieAuth?.sessionCookie,
      siteType: params.account.site_type,
      expectedUserId,
      trigger: resolveTurnstilePreTrigger(params.account),
      tempWindowRequestSource: params.tempWindowRequestSource,
      protectionBypassExecution: params.protectionBypassExecution,
    })
  } catch (error: unknown) {
    const errorMessage = getProviderErrorMessage(error)
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_PAGE_UNAVAILABLE,
      messageKey: NEW_API_MESSAGE_KEYS.nativePageTriggerFailed,
      messageParams: { checkInUrl },
      rawMessage: errorMessage || undefined,
    }
  }

  if (!action.success || action.reason !== "clicked") {
    return resolveNativePageFailureResult({
      action,
      checkInUrl,
    })
  }

  const checkedInToday = await pollCheckedInTodayStatus(
    params.account,
    params.tempWindowRequestSource,
    params.protectionBypassExecution,
    checkInUrl,
  )
  if (checkedInToday === true) {
    return {
      status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
      messageKey:
        AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.alreadyCheckedToday,
      data: action,
    }
  }

  return {
    status: CHECKIN_RESULT_STATUS.FAILED,
    reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
    messageKey: NEW_API_MESSAGE_KEYS.nativePageStatusUnconfirmed,
    messageParams: { checkInUrl },
    rawMessage: action.error || undefined,
    data: action,
  }
}

/**
 * Run one Turnstile-assisted temp-window check-in attempt.
 */
async function runTurnstileAssistedAttempt(params: {
  assistedParams: ReturnType<typeof buildTurnstileAssistedParams>
  useIncognito: boolean
}): Promise<TempWindowTurnstileFetch | null> {
  return await tempWindowTurnstileFetch({
    ...params.assistedParams,
    ...(params.useIncognito ? { useIncognito: true } : {}),
  })
}

/**
 * Prefer an incognito Turnstile context for access-token accounts.
 */
async function runPreferredTurnstileAssistedAttempt(params: {
  account: SiteAccount
  assistedParams: ReturnType<typeof buildTurnstileAssistedParams>
}): Promise<TurnstileAssistedAttempt> {
  // These pages render the check-in button only in the signed-in browser
  // session. An incognito page cannot trigger the widget that yields a token.
  if (
    requiresAuthenticatedTurnstilePage(params.account) ||
    getEffectiveAuthType(params.account) !== AuthTypeEnum.AccessToken
  ) {
    return {
      assisted: await runTurnstileAssistedAttempt({
        assistedParams: params.assistedParams,
        useIncognito: false,
      }),
      usedIncognito: false,
      incognitoAllowed: null,
    }
  }

  const incognitoAllowed = await isAllowedIncognitoAccess()
  if (incognitoAllowed === true) {
    return {
      assisted: await runTurnstileAssistedAttempt({
        assistedParams: params.assistedParams,
        useIncognito: true,
      }),
      usedIncognito: true,
      incognitoAllowed,
    }
  }

  return {
    assisted: await runTurnstileAssistedAttempt({
      assistedParams: params.assistedParams,
      useIncognito: false,
    }),
    usedIncognito: false,
    incognitoAllowed,
  }
}

/**
 * Use the already signed-in page first, and leave it open if a human challenge
 * still needs completion. No POST is sent without a real Turnstile token.
 */
async function tryExistingAuthenticatedPageCheckin(params: {
  account: SiteAccount
  checkInUrl: string
  readPageCheckInStatus: () => Promise<
    { checkedInToday?: boolean; enabled: boolean } | undefined
  >
}): Promise<CheckinResult | null> {
  if (!requiresAuthenticatedTurnstilePage(params.account)) return null
  const pageOrigin = new URL(params.checkInUrl).origin
  const tabs = await getAllTabs()
  const tab = tabs.find((candidate) => {
    if (candidate.id == null || candidate.incognito === true || !candidate.url)
      return false
    try {
      const url = new URL(candidate.url)
      return url.origin === pageOrigin && url.pathname === "/profile"
    } catch {
      return false
    }
  })
  if (tab?.id == null) return null

  const previousActiveTabId = tabs.find(
    (candidate) =>
      candidate.windowId === tab.windowId &&
      candidate.active &&
      candidate.id != null &&
      candidate.id !== tab.id,
  )?.id
  const previousFocusedWindowId = (await getAllWindows().catch(() => [])).find(
    (window) => window.focused && window.id !== tab.windowId,
  )?.id
  await focusTab(tab)
  try {
    const expectedUserId = normalizeAccountIdentity(
      params.account.account_info?.id,
    )
    const browserUserId = expectedUserId
      ? await readAccountBrowserIdentityFromTab({
          tabId: tab.id,
          baseUrl: params.checkInUrl,
          siteType: params.account.site_type,
          candidateUserIds: [expectedUserId],
        })
      : null
    // A modern dashboard keeps its Bearer in memory rather than localStorage.
    // Only explicitly refresh when passive identity is missing; an observed
    // different user must never be overridden by a session probe.
    const session =
      expectedUserId && browserUserId == null
        ? await resolveNewApiBrowserSession({
            tabId: tab.id,
            pageUrl: params.checkInUrl,
            account: params.account,
            expectedUserId,
          })
        : null
    if (!expectedUserId || (browserUserId !== expectedUserId && !session)) {
      return {
        status: CHECKIN_RESULT_STATUS.FAILED,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED,
        messageKey:
          browserUserId != null
            ? NEW_API_MESSAGE_KEYS.nativePageIdentityMismatch
            : NEW_API_MESSAGE_KEYS.nativePageIdentityMissing,
        messageParams: { checkInUrl: params.checkInUrl },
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
        messageKey: NEW_API_MESSAGE_KEYS.nativePageStatusUnconfirmed,
        messageParams: { checkInUrl: params.checkInUrl },
      }
    }
    const requestId = safeRandomUUID(
      `existing-page-turnstile-${params.account.id}`,
    )
    const solverController = new AbortController()
    let relayDiagnostic: BrowserRelayTurnstileDiagnostic | undefined
    const solverAttempt = clickTurnstileWithBrowserRelay({
      pageUrl: params.checkInUrl,
      signal: solverController.signal,
      timeoutMs: 30_000,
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
        tab.id,
        {
          action: RuntimeActionIds.ContentWaitForTurnstileToken,
          requestId,
          timeoutMs: 30_000,
          preTrigger: resolveTurnstilePreTrigger(params.account),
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
        messageKey: NEW_API_MESSAGE_KEYS.turnstileActionUnconfirmed,
        messageParams: { checkInUrl: params.checkInUrl, diagnostic },
      }
    }

    if (!token) {
      return {
        status: CHECKIN_RESULT_STATUS.FAILED,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED,
        messageKey: NEW_API_MESSAGE_KEYS.turnstileAutomationStopped,
        messageParams: { checkInUrl: params.checkInUrl, diagnostic },
      }
    }

    const fetchUrl = new URL(
      joinUrl(
        getCheckInPageRequestBaseUrl(params.account, params.checkInUrl),
        ENDPOINT,
      ),
    )
    fetchUrl.searchParams.set(TURNSTILE_DEFAULT_QUERY_PARAM_NAME, token)
    const response = await sendTabMessageWithRetry<{
      success?: boolean
      data?: NewApiCheckInResponse
      error?: string
    }>(
      tab.id,
      {
        action: RuntimeActionIds.ContentPerformTempWindowFetch,
        requestId,
        expectedOrigin: pageOrigin,
        fetchUrl: fetchUrl.toString(),
        fetchOptions: normalizeRequestInitForMessage({
          ...getTurnstileAssistedFetchOptions(params.account),
          ...(session
            ? {
                credentials: session.fetchOptions.credentials,
                headers: {
                  ...getTurnstileAssistedFetchOptions(params.account).headers,
                  ...session.fetchOptions.headers,
                },
              }
            : {}),
        }),
        responseType: "json",
      },
      { maxAttempts: 1, frameId: 0 },
    )

    const confirmed = await pollNewApiBrowserCheckInStatus(readStatus)
    if (confirmed === true) {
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
      messageKey: NEW_API_MESSAGE_KEYS.nativePageStatusUnconfirmed,
      messageParams: { checkInUrl: params.checkInUrl },
      rawMessage: response?.error || undefined,
    }
  } finally {
    if (previousActiveTabId != null) {
      await updateTab(previousActiveTabId, { active: true }).catch(() => {})
    }
    if (previousFocusedWindowId != null) {
      await updateWindow(previousFocusedWindowId, { focused: true }).catch(
        () => {},
      )
    }
  }
}

/**
 * When the initial check-in attempt indicates Turnstile verification is required,
 */
async function resolveTurnstileAssistedCheckinResult(params: {
  account: SiteAccount
  responseMessage: string
  tempWindowRequestSource: TempWindowRequestSource
  protectionBypassExecution: ProtectionBypassExecution
}): Promise<CheckinResult> {
  const checkInUrl = await resolveCheckInUrl(params.account)
  if (!checkInUrl) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_PAGE_UNAVAILABLE,
      messageKey: AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.checkinFailed,
      rawMessage: params.responseMessage,
    }
  }
  // A failed direct POST proves the deployment requires Turnstile. The
  // authenticated page action is only a pre-trigger inside this token flow;
  // a plain page click cannot replace the widget result.
  const assistedParams = buildTurnstileAssistedParams(
    params.account,
    checkInUrl,
    params.tempWindowRequestSource,
    params.protectionBypassExecution,
  )
  const pageRequest = {
    ...createCheckInRequest(
      params.account,
      params.tempWindowRequestSource,
      params.protectionBypassExecution,
    ),
    baseUrl: getCheckInPageRequestBaseUrl(params.account, checkInUrl),
  }
  const readPageCheckInStatus = async () =>
    await fetchCheckedInTodayStatus(
      params.account,
      params.tempWindowRequestSource,
      params.protectionBypassExecution,
      false,
      undefined,
      false,
      pageRequest,
    )

  const existingPageResult = await tryExistingAuthenticatedPageCheckin({
    account: params.account,
    checkInUrl,
    readPageCheckInStatus,
  })
  if (existingPageResult) return existingPageResult

  const initialAttempt = await runPreferredTurnstileAssistedAttempt({
    account: params.account,
    assistedParams,
  })
  let assisted = initialAttempt.assisted

  if (!assisted) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_PAGE_UNAVAILABLE,
      messageKey: AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.checkinFailed,
      rawMessage: params.responseMessage,
      data: assisted ?? undefined,
    }
  }

  if (
    assisted.turnstile?.identityStatus === "missing" ||
    assisted.turnstile?.identityStatus === "mismatch"
  ) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED,
      messageKey:
        assisted.turnstile.identityStatus === "mismatch"
          ? NEW_API_MESSAGE_KEYS.nativePageIdentityMismatch
          : NEW_API_MESSAGE_KEYS.nativePageIdentityMissing,
      messageParams: { checkInUrl },
    }
  }
  if (
    assisted.success &&
    requiresAuthenticatedTurnstilePage(params.account) &&
    assisted.turnstile?.identityStatus !== "verified"
  ) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED,
      messageKey: NEW_API_MESSAGE_KEYS.nativePageIdentityMissing,
      messageParams: { checkInUrl },
    }
  }

  if (!assisted.success) {
    if (assisted.turnstile?.status !== "token_obtained") {
      const checkedInToday = (await readPageCheckInStatus())?.checkedInToday
      if (checkedInToday === true) {
        return {
          status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
          messageKey:
            AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.alreadyCheckedToday,
          data: assisted ?? undefined,
        }
      }

      if (
        initialAttempt.usedIncognito &&
        !requiresAuthenticatedTurnstilePage(params.account)
      ) {
        const normalAssisted = await runTurnstileAssistedAttempt({
          assistedParams,
          useIncognito: false,
        })

        if (normalAssisted) {
          const normalPayload = normalAssisted.data as
            | NewApiCheckInResponse
            | undefined
          const normalMessage = normalizeCheckinMessage(normalPayload?.message)
          const normalResult =
            normalAssisted.turnstile?.status === "token_obtained"
              ? resolveStandardCheckinResult({
                  payload: normalPayload,
                  message: normalMessage,
                })
              : null

          if (normalResult) {
            return normalResult
          }

          if (
            normalAssisted.success ||
            normalAssisted.turnstile?.status === "token_obtained"
          ) {
            assisted = normalAssisted
          }
        }
      }

      /**
       * Multi-account edge case:
       * - The API call is made with this account's auth (usually access token),
       *   but the temp-context page inherits the user's currently logged-in web UI.
       * - When that web UI user has already checked in, the check-in page may not
       *   render Turnstile anymore, so no token can be obtained.
       *
       * Retrying once in an incognito/private temp window provides a clean storage
       * context that can render Turnstile again (typically via login redirects),
       * without mutating normal browsing state.
       */
      if (
        !requiresAuthenticatedTurnstilePage(params.account) &&
        !initialAttempt.usedIncognito &&
        assisted.turnstile?.status === "not_present" &&
        !assisted.turnstile?.hasTurnstile
      ) {
        if (initialAttempt.incognitoAllowed === false) {
          return {
            status: CHECKIN_RESULT_STATUS.FAILED,
            messageKey: NEW_API_MESSAGE_KEYS.turnstileIncognitoAccessRequired,
            messageParams: { checkInUrl },
            reasonCode: AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED,
            data: assisted ?? undefined,
          }
        }

        const incognitoResult = await maybeRetryTurnstileInIncognito({
          assisted,
          assistedParams,
          checkInUrl,
        })
        if (incognitoResult) {
          return incognitoResult
        }
      }

      return {
        status: CHECKIN_RESULT_STATUS.FAILED,
        messageKey: NEW_API_MESSAGE_KEYS.turnstileManualRequired,
        messageParams: { checkInUrl },
        rawMessage: assisted.error || params.responseMessage || undefined,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED,
        data: assisted ?? undefined,
      }
    }

    if ((await readPageCheckInStatus())?.checkedInToday === true) {
      return {
        status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
        messageKey:
          AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.alreadyCheckedToday,
        data: assisted,
      }
    }
    if (requiresAuthenticatedTurnstilePage(params.account)) {
      return {
        status: CHECKIN_RESULT_STATUS.UNCERTAIN,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
        messageKey: NEW_API_MESSAGE_KEYS.nativePageStatusUnconfirmed,
        messageParams: { checkInUrl },
        data: assisted,
      }
    }
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.UPSTREAM_ERROR,
      rawMessage: assisted.error || params.responseMessage || undefined,
      messageKey: assisted.error
        ? undefined
        : AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.checkinFailed,
      data: assisted ?? undefined,
    }
  }

  const assistedPayload = assisted.data as NewApiCheckInResponse | undefined
  const assistedMessage = normalizeCheckinMessage(assistedPayload?.message)

  const assistedResult =
    assisted.turnstile?.status === "token_obtained"
      ? resolveStandardCheckinResult({
          payload: assistedPayload,
          message: assistedMessage,
        })
      : null
  if (assistedResult) {
    if (requiresAuthenticatedTurnstilePage(params.account)) {
      const confirmed = (await readPageCheckInStatus())?.checkedInToday
      if (confirmed !== true) {
        return {
          status: CHECKIN_RESULT_STATUS.UNCERTAIN,
          reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
          messageKey: NEW_API_MESSAGE_KEYS.nativePageStatusUnconfirmed,
          messageParams: { checkInUrl },
          data: assistedPayload ?? undefined,
        }
      }
    }
    return assistedResult
  }

  if (assisted.turnstile?.status !== "token_obtained") {
    const checkedInToday = (await readPageCheckInStatus())?.checkedInToday
    if (checkedInToday === true) {
      return {
        status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
        messageKey:
          AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.alreadyCheckedToday,
        data: assistedPayload ?? undefined,
      }
    }

    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      messageKey: NEW_API_MESSAGE_KEYS.turnstileManualRequired,
      messageParams: { checkInUrl },
      rawMessage: params.responseMessage || assistedMessage || undefined,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED,
      data: assistedPayload ?? undefined,
    }
  }

  if ((await readPageCheckInStatus())?.checkedInToday === true) {
    return {
      status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
      messageKey:
        AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.alreadyCheckedToday,
      data: assistedPayload ?? undefined,
    }
  }
  if (requiresAuthenticatedTurnstilePage(params.account)) {
    return {
      status: CHECKIN_RESULT_STATUS.UNCERTAIN,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
      messageKey: NEW_API_MESSAGE_KEYS.nativePageStatusUnconfirmed,
      messageParams: { checkInUrl },
      data: assistedPayload ?? undefined,
    }
  }
  return {
    status: CHECKIN_RESULT_STATUS.FAILED,
    reasonCode: AUTO_CHECKIN_SKIP_REASON.UPSTREAM_ERROR,
    rawMessage: assistedMessage || undefined,
    messageKey: assistedMessage
      ? undefined
      : AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.checkinFailed,
    data: assistedPayload ?? undefined,
  }
}

/**
 * Call POST /api/user/checkin to perform the daily check-in.
 */
async function performCheckin(
  account: SiteAccount,
  tempWindowRequestSource: TempWindowRequestSource,
  protectionBypassExecution: ProtectionBypassExecution,
  mutationLifecycle?: AutoCheckinProviderContext["mutationLifecycle"],
): Promise<NewApiCheckInResponse> {
  return await newApiFamilyRequests.envelope<NewApiCheckInRecord>(
    createCheckInRequest(
      account,
      tempWindowRequestSource,
      protectionBypassExecution,
      mutationLifecycle,
    ),
    {
      endpoint: ENDPOINT,
      options: {
        method: "POST",
        body: "{}",
      },
    },
  )
}

/**
 * Extract a provider error message without assuming the thrown value shape.
 */
function getProviderErrorMessage(error: unknown): string {
  if (typeof error === "string") return error
  if (error instanceof Error) return error.message
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>
    if (typeof record.message === "string") return record.message
  }
  return ""
}

/**
 * Resolve the persisted reason of a direct check-in rejection that already
 * carries upstream copy, so the row keeps a filterable classification.
 */
function resolveDirectFailureReason(params: {
  message: string
  error?: unknown
}): AutoCheckinSkipReason {
  if (isEndpointUnsupportedFailure(params)) {
    return AUTO_CHECKIN_SKIP_REASON.NO_PROVIDER
  }
  if (isPermissionFailureMessage(params.message)) {
    return AUTO_CHECKIN_SKIP_REASON.PERMISSION_DENIED
  }
  if (isAuthOrPermissionFailureMessage(params.message)) {
    return AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED
  }
  if (isRateLimitedMessage(params.message)) {
    return AUTO_CHECKIN_SKIP_REASON.UPSTREAM_ERROR
  }
  if (isTurnstileRelatedMessage(params.message)) {
    return AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED
  }

  return AUTO_CHECKIN_SKIP_REASON.UPSTREAM_ERROR
}

/**
 * Provider entry: execute check-in directly and normalize the response.
 */
async function checkinNewApi(
  account: SiteAccount,
  context: AutoCheckinProviderContext,
): Promise<CheckinResult> {
  const tempWindowRequestSource = normalizeTempWindowRequestSource(
    context.tempWindowRequestSource,
  )
  try {
    if (requiresAuthenticatedTurnstilePage(account)) {
      const checkInUrl = await resolveCheckInUrl(account)
      if (checkInUrl) {
        const pageRequest = {
          ...createCheckInRequest(
            account,
            tempWindowRequestSource,
            context.protectionBypassExecution,
          ),
          baseUrl: getCheckInPageRequestBaseUrl(account, checkInUrl),
        }
        const pageResult = await tryExistingAuthenticatedPageCheckin({
          account,
          checkInUrl,
          readPageCheckInStatus: async () =>
            await fetchCheckedInTodayStatus(
              account,
              tempWindowRequestSource,
              context.protectionBypassExecution,
              false,
              undefined,
              false,
              pageRequest,
            ),
        })
        if (pageResult) return pageResult
      }
    }
    const checkinResponse = await performCheckin(
      account,
      tempWindowRequestSource,
      context.protectionBypassExecution,
      context.mutationLifecycle,
    )
    const responseMessage = normalizeCheckinMessage(checkinResponse.message)

    if (!checkinResponse.success) {
      const statusAfterFailure = await fetchCheckedInTodayStatus(
        account,
        tempWindowRequestSource,
        context.protectionBypassExecution,
      )
      if (statusAfterFailure?.enabled === false) {
        return {
          status: CHECKIN_RESULT_STATUS.FAILED,
          reasonCode: AUTO_CHECKIN_SKIP_REASON.METHOD_DISABLED,
          messageKey:
            AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.checkinDisabled,
          rawMessage: responseMessage || undefined,
          data: checkinResponse,
        }
      }
      if (statusAfterFailure?.checkedInToday === true) {
        return {
          status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
          rawMessage: responseMessage || undefined,
          data: checkinResponse.data,
        }
      }
    }

    const standardResult = resolveStandardCheckinResult({
      payload: checkinResponse,
      message: responseMessage,
    })
    if (standardResult) {
      return standardResult
    }

    if (
      responseMessage &&
      isTurnstileRequiredMessage(responseMessage) &&
      !checkinResponse.success
    ) {
      return await resolveTurnstileAssistedCheckinResult({
        account,
        responseMessage,
        tempWindowRequestSource,
        protectionBypassExecution: context.protectionBypassExecution,
      })
    }

    if (
      shouldAttemptNativePageCheckinFallback({
        success: checkinResponse.success,
        message: responseMessage,
      })
    ) {
      return await resolveNativePageCheckinResult({
        account,
        responseMessage,
        tempWindowRequestSource,
        protectionBypassExecution: context.protectionBypassExecution,
      })
    }

    const directReason = resolveDirectFailureReason({
      message: responseMessage,
    })
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: directReason,
      rawMessage: responseMessage || undefined,
      messageKey: responseMessage
        ? undefined
        : AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.checkinFailed,
      data: checkinResponse ?? undefined,
    }
  } catch (error: unknown) {
    if (context.mutationLifecycle?.dispatched) {
      return resolveProviderErrorResult({
        error,
        mutationDispatched: true,
      })
    }

    const errorMessage = getProviderErrorMessage(error)
    if (
      await isCheckInDisabled(
        createCheckInRequest(
          account,
          tempWindowRequestSource,
          context.protectionBypassExecution,
        ),
      )
    ) {
      return resolveProviderErrorResult({
        error,
        mutationDispatched: context.mutationLifecycle?.dispatched,
      })
    }
    if (
      shouldAttemptNativePageCheckinFallback({
        success: false,
        message: errorMessage,
        error,
      })
    ) {
      return await resolveNativePageCheckinResult({
        account,
        responseMessage: errorMessage,
        tempWindowRequestSource,
        protectionBypassExecution: context.protectionBypassExecution,
      })
    }

    return resolveProviderErrorResult({
      error,
      mutationDispatched: context.mutationLifecycle?.dispatched,
    })
  }
}

/**
 * Determine whether this account has the required configuration for check-in.
 */
function getReadiness(account: SiteAccount) {
  if (!account.account_info?.id) {
    return {
      ready: false,
      reason: CHECK_IN_PROVIDER_READINESS_REASONS.AccountDataMissing,
    } as const
  }

  // These methods can use an independently verified logged-in dashboard.
  if (requiresAuthenticatedTurnstilePage(account))
    return { ready: true } as const

  const authType = getEffectiveAuthType(account)

  if (authType === AuthTypeEnum.AccessToken) {
    return account.account_info?.access_token
      ? ({ ready: true } as const)
      : ({
          ready: false,
          reason: CHECK_IN_PROVIDER_READINESS_REASONS.CredentialsMissing,
        } as const)
  }

  return { ready: true } as const
}

/**
 * Exported provider implementation for `site_type = new-api`.
 */
const getStatus: NonNullable<AutoCheckinProvider["getStatus"]> = async ({
  account,
  request,
  observedAt,
  signal,
  forCheckInExecution,
}) => {
  const pageUrl =
    account &&
    forCheckInExecution &&
    requiresAuthenticatedTurnstilePage(account)
      ? await resolveCheckInUrl(account)
      : undefined
  const browserObservation =
    account && pageUrl
      ? await readNewApiBrowserExecutionStatus(account, pageUrl)
      : undefined
  const observation =
    browserObservation ??
    (await fetchCheckedInTodayStatus(
      account,
      undefined,
      undefined,
      true,
      signal,
      true,
      request,
    ))
  return observation
    ? {
        outcome: CHECK_IN_METHOD_STATUS_OUTCOMES.Known,
        availability: observation.enabled
          ? CHECK_IN_METHOD_AVAILABILITIES.Enabled
          : CHECK_IN_METHOD_AVAILABILITIES.Disabled,
        ...(typeof observation.checkedInToday === "boolean"
          ? {
              today: observation.checkedInToday
                ? CHECK_IN_METHOD_TODAY_STATUSES.Checked
                : CHECK_IN_METHOD_TODAY_STATUSES.NotChecked,
            }
          : {}),
        evidence: {
          source: CHECK_IN_METHOD_STATUS_EVIDENCE_SOURCES.Probe,
          observedAt,
        },
      }
    : undefined
}

/** Classifies legacy permission envelopes without treating them as support evidence. */
function classifyStatusError(error: unknown) {
  // New API's auth middleware uses AUTH_INSUFFICIENT_PRIVILEGE; older
  // deployments (including AgentRouter) return only the localized message.
  // https://github.com/QuantumNous/new-api/blob/2d8e50bf36e94200b809dfb39e73624ec48b1e23/middleware/auth.go
  if (
    error instanceof ApiError &&
    error.code === API_ERROR_CODES.BUSINESS_ERROR &&
    (error.statusCode === undefined || error.statusCode === 200) &&
    (error.upstreamCode === "AUTH_INSUFFICIENT_PRIVILEGE" ||
      error.message.trim() === "无权进行此操作，权限不足" ||
      error.message.trim() === "Permission denied. Insufficient privileges.")
  ) {
    return CHECK_IN_METHOD_UNKNOWN_REASON_CODES.PermissionDenied
  }
  return getCheckInMethodUnknownReason(error)
}

export const newApiProvider: AutoCheckinProvider = {
  requiresAuthoritativeStatusBeforeMutation: true,
  classifyStatusError,
  getReadiness,
  prepareExecution: async (account) => {
    if (!requiresAuthenticatedTurnstilePage(account)) return undefined
    const pageUrl = await resolveCheckInUrl(account)
    return pageUrl ? await prepareNewApiBrowserPage(pageUrl) : undefined
  },
  detect: (context) =>
    detectWithStatusReadback(context, getStatus, classifyStatusError),
  getStatus,
  checkIn: checkinNewApi,
}
