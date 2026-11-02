/**
 * WONG公益站 auto check-in provider.
 *
 * Responsibilities:
 * - Perform daily check-in directly via POST `/api/user/checkin`.
 * - Normalize backend variations (success flags, `checked_in`, and message strings)
 *   into the project-wide `CheckinResultStatus` shape.
 */
import {
  CHECK_IN_METHOD_AVAILABILITIES,
  CHECK_IN_METHOD_STATUS_EVIDENCE_SOURCES,
  CHECK_IN_METHOD_STATUS_OUTCOMES,
  CHECK_IN_METHOD_TODAY_STATUSES,
  CHECK_IN_PROVIDER_READINESS_REASONS,
} from "~/constants/checkIn"
import { normalizeAccountIdentity } from "~/services/accounts/identity/accountIdentity"
import { newApiFamilyRequests } from "~/services/apiService/newApiFamily/request"
import type {
  WongCheckinApiResponse,
  WongCheckinStatusData,
} from "~/services/apiService/wong"
import type {
  AutoCheckinProvider,
  AutoCheckinProviderContext,
} from "~/services/checkin/autoCheckin/providers/contracts"
import { detectWithStatusReadback } from "~/services/checkin/autoCheckin/providers/detection"
import {
  AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS,
  AUTO_CHECKIN_USER_CHECKIN_ENDPOINT,
  createUpstreamFailureResult,
  getEffectiveAuthType,
  isAlreadyCheckedMessage,
  normalizeCheckinMessage,
  readQuotaReward,
  resolveProviderErrorResult,
} from "~/services/checkin/autoCheckin/providers/shared"
import type { AutoCheckinProviderOutcome } from "~/services/checkin/autoCheckin/providers/types"
import { runOneSite } from "~/services/checkin/personalGroup/runner"
import { PERSONAL_CHECKIN_SITES } from "~/services/checkin/personalGroup/siteActions"
import type { SiteAccount } from "~/types"
import { AuthTypeEnum } from "~/types"
import {
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
} from "~/types/autoCheckin"
import type { TempWindowRequestSource } from "~/types/tempWindowFetch"
import { getAllTabs } from "~/utils/browser/tabs"
import { normalizeTempWindowRequestSource } from "~/utils/browser/tempWindowRequestSource"

/**
 * WONG daily check-in endpoint.
 *
 * - GET: fetch current day's check-in status.
 * - POST: perform check-in.
 */
const ENDPOINT = AUTO_CHECKIN_USER_CHECKIN_ENDPOINT
const WONG_ORIGIN = "https://wzw.pp.ua"

/** Is wong origin. */
function isWongOrigin(url: string): boolean {
  try {
    return new URL(url).origin === WONG_ORIGIN
  } catch {
    return false
  }
}

// The observed WONG deployment contract uses GET for readback and POST for
// execution on this endpoint; passive discovery must use only the GET branch.

/**
 * Call POST /api/user/checkin to perform the daily check-in.
 */
async function performCheckin(
  account: SiteAccount,
  tempWindowRequestSource: TempWindowRequestSource,
  protectionBypassExecution?: AutoCheckinProviderContext["protectionBypassExecution"],
  mutationLifecycle?: AutoCheckinProviderContext["mutationLifecycle"],
): Promise<WongCheckinApiResponse> {
  const { site_url, account_info } = account

  return await newApiFamilyRequests.envelope<WongCheckinStatusData | undefined>(
    {
      baseUrl: site_url,
      accountId: account.id,
      cookieAuthSessionCookie: account.cookieAuth?.sessionCookie,
      auth: {
        authType: getEffectiveAuthType(account),
        userId: account_info.id,
        accessToken: account_info.access_token,
      },
      tempWindowRequestSource,
      ...(protectionBypassExecution ? { protectionBypassExecution } : {}),
      ...(mutationLifecycle ? { observer: mutationLifecycle } : {}),
    },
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
 * Provider entry: execute check-in directly and normalize the response.
 */
async function checkinWongGongyi(
  account: SiteAccount,
  context: AutoCheckinProviderContext,
): Promise<AutoCheckinProviderOutcome> {
  const tempWindowRequestSource = normalizeTempWindowRequestSource(
    context.tempWindowRequestSource,
  )
  if (isWongOrigin(account.site_url)) {
    let hasSignedInPage = false
    try {
      hasSignedInPage = (await getAllTabs()).some((tab) => {
        if (!tab.url) return false
        try {
          const url = new URL(tab.url)
          return url.origin === WONG_ORIGIN && url.pathname === "/console/topup"
        } catch {
          return false
        }
      })
    } catch {
      // Preserve the saved-credential path when browser tab enumeration fails.
    }
    if (hasSignedInPage) {
      const expectedUserId = normalizeAccountIdentity(account.account_info.id)
      if (!expectedUserId) {
        return {
          status: CHECKIN_RESULT_STATUS.FAILED,
          reasonCode: AUTO_CHECKIN_SKIP_REASON.ACCOUNT_DATA_MISSING,
        }
      }
      const browserResult = await runOneSite(
        PERSONAL_CHECKIN_SITES.Wong,
        context.protectionBypassExecution,
        tempWindowRequestSource,
        expectedUserId,
      )
      switch (browserResult.outcome) {
        case "success":
          return { status: CHECKIN_RESULT_STATUS.SUCCESS }
        case "already_checked":
          return { status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED }
        case "authentication_required":
          return {
            status: CHECKIN_RESULT_STATUS.FAILED,
            reasonCode: AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED,
          }
        case "verification_required":
          return {
            status: CHECKIN_RESULT_STATUS.FAILED,
            reasonCode: AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED,
          }
        case "unavailable":
          return {
            status: CHECKIN_RESULT_STATUS.SKIPPED,
            reasonCode: AUTO_CHECKIN_SKIP_REASON.STATUS_UNAVAILABLE,
          }
        case "uncertain":
          return {
            status: CHECKIN_RESULT_STATUS.UNCERTAIN,
            reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
          }
      }
    }
  }
  try {
    const checkinResponse = await performCheckin(
      account,
      tempWindowRequestSource,
      context.protectionBypassExecution,
      context.mutationLifecycle,
    )
    const responseMessage = normalizeCheckinMessage(checkinResponse.message)

    if (checkinResponse.data?.enabled === false) {
      return {
        status: CHECKIN_RESULT_STATUS.FAILED,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.METHOD_DISABLED,
        messageKey: "autoCheckin:providerWong.checkinDisabled",
        rawMessage: responseMessage || undefined,
        data: checkinResponse.data,
      }
    }

    const hasStructuredCheckedIn =
      typeof checkinResponse.data?.checked_in === "boolean"

    if (
      checkinResponse.data?.checked_in === true ||
      (!hasStructuredCheckedIn &&
        responseMessage &&
        isAlreadyCheckedMessage(responseMessage))
    ) {
      return {
        status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED,
        rawMessage: responseMessage || undefined,
        messageKey: responseMessage
          ? undefined
          : AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.alreadyCheckedToday,
        data: checkinResponse.data,
      }
    }

    if (checkinResponse.success) {
      return {
        status: CHECKIN_RESULT_STATUS.SUCCESS,
        rawMessage: responseMessage || undefined,
        messageKey: responseMessage
          ? undefined
          : AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS.checkinSuccessful,
        // The deployment answers with the day's awarded quota; its own console
        // renders it as "恭喜获得额度：{quota}".
        reward: readQuotaReward(checkinResponse.data?.quota),
        data: checkinResponse.data,
      }
    }

    return createUpstreamFailureResult({
      rawMessage: responseMessage,
      data: checkinResponse,
    })
  } catch (error: unknown) {
    return resolveProviderErrorResult({
      error,
      mutationDispatched: context.mutationLifecycle?.dispatched,
    })
  }
}

/**
 * Determine whether this account has the required configuration for WONG check-in.
 */
function getReadiness(account: SiteAccount) {
  if (!account.account_info?.id) {
    return {
      ready: false,
      reason: CHECK_IN_PROVIDER_READINESS_REASONS.AccountDataMissing,
    } as const
  }

  // The canonical deployment can sign in with its current browser session;
  // an old or missing access token must not disable that configured account.
  if (isWongOrigin(account.site_url)) return { ready: true } as const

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
 * Exported provider implementation for `site_type = wong-gongyi`.
 */
const getStatus: NonNullable<AutoCheckinProvider["getStatus"]> = async ({
  account,
  request,
  observedAt,
  signal,
}) => {
  const statusRequest =
    request ??
    (account
      ? {
          baseUrl: account.site_url,
          accountId: account.id,
          cookieAuthSessionCookie: account.cookieAuth?.sessionCookie,
          auth: {
            authType: getEffectiveAuthType(account),
            userId: account.account_info.id,
            accessToken: account.account_info.access_token,
          },
        }
      : undefined)
  if (!statusRequest) return undefined
  const response = await newApiFamilyRequests.envelope<
    WongCheckinStatusData | undefined
  >(statusRequest, {
    endpoint: ENDPOINT,
    options: { method: "GET", cache: "no-store", signal },
  })
  const checkedIn = response.data?.checked_in
  const enabled = response.data?.enabled
  const alreadyChecked =
    checkedIn === true ||
    (checkedIn === undefined &&
      isAlreadyCheckedMessage(normalizeCheckinMessage(response.message)))
  if (enabled === false && checkedIn === false) {
    return {
      outcome: CHECK_IN_METHOD_STATUS_OUTCOMES.Known,
      availability: CHECK_IN_METHOD_AVAILABILITIES.Disabled,
      today: CHECK_IN_METHOD_TODAY_STATUSES.NotChecked,
      evidence: {
        source: CHECK_IN_METHOD_STATUS_EVIDENCE_SOURCES.Probe,
        observedAt,
      },
    }
  }
  if (!alreadyChecked && !(response.success && checkedIn === false)) {
    return undefined
  }
  return {
    outcome: CHECK_IN_METHOD_STATUS_OUTCOMES.Known,
    availability:
      enabled === false
        ? CHECK_IN_METHOD_AVAILABILITIES.Disabled
        : CHECK_IN_METHOD_AVAILABILITIES.Enabled,
    today: alreadyChecked
      ? CHECK_IN_METHOD_TODAY_STATUSES.Checked
      : CHECK_IN_METHOD_TODAY_STATUSES.NotChecked,
    evidence: {
      source: CHECK_IN_METHOD_STATUS_EVIDENCE_SOURCES.Probe,
      observedAt,
    },
  }
}

export const wongGongyiProvider: AutoCheckinProvider = {
  getReadiness,
  detect: (context) => detectWithStatusReadback(context, getStatus),
  getStatus,
  checkIn: checkinWongGongyi,
}
