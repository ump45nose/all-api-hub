/**
 * Personal WONG公益站 provider over the shared WONG provider.
 *
 * The owner's deployment checks in through its signed-in console page when one
 * is open; every WONG account keeps the tolerant status readback below.
 */
import {
  CHECK_IN_METHOD_AVAILABILITIES,
  CHECK_IN_METHOD_STATUS_EVIDENCE_SOURCES,
  CHECK_IN_METHOD_STATUS_OUTCOMES,
  CHECK_IN_METHOD_TODAY_STATUSES,
} from "~/constants/checkIn"
import { normalizeAccountIdentity } from "~/services/accounts/identity/accountIdentity"
import { newApiFamilyRequests } from "~/services/apiService/newApiFamily/request"
import type { WongCheckinStatusData } from "~/services/apiService/wong"
import { API_DIRECT_REQUEST_REASONS } from "~/services/apiTransport/type"
import type {
  AutoCheckinProvider,
  AutoCheckinProviderContext,
} from "~/services/checkin/autoCheckin/providers/contracts"
import { detectWithStatusReadback } from "~/services/checkin/autoCheckin/providers/detection"
import { resolvePersonalCheckinOutcome } from "~/services/checkin/autoCheckin/providers/personalBrowser"
import {
  AUTO_CHECKIN_USER_CHECKIN_ENDPOINT,
  getEffectiveAuthType,
  isAlreadyCheckedMessage,
  normalizeCheckinMessage,
} from "~/services/checkin/autoCheckin/providers/shared"
import type { AutoCheckinProviderOutcome } from "~/services/checkin/autoCheckin/providers/types"
import { wongGongyiProvider } from "~/services/checkin/autoCheckin/providers/wong"
import { runOneSite } from "~/services/checkin/personalGroup/runner"
import { PERSONAL_CHECKIN_SITES } from "~/services/checkin/personalGroup/siteActions"
import { PERSONAL_BROWSER_CHECKIN_SITES } from "~/services/personalSites/sites"
import type { SiteAccount } from "~/types"
import {
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
} from "~/types/autoCheckin"
import { getAllTabs } from "~/utils/browser/tabs"
import { normalizeTempWindowRequestSource } from "~/utils/browser/tempWindowRequestSource"

const WONG = PERSONAL_BROWSER_CHECKIN_SITES.wong

/** Is the owner's WONG deployment. */
function isPersonalWongOrigin(url: string): boolean {
  try {
    return new URL(url).origin === WONG.origin
  } catch {
    return false
  }
}

/** Has a signed-in WONG console page open. */
async function hasSignedInWongPage(): Promise<boolean> {
  try {
    return (await getAllTabs()).some((tab) => {
      if (!tab.url) return false
      try {
        const url = new URL(tab.url)
        return url.origin === WONG.origin && url.pathname === WONG.checkInPath
      } catch {
        return false
      }
    })
  } catch {
    // Preserve the saved-credential path when browser tab enumeration fails.
    return false
  }
}

/** Uses the signed-in page for the owner's deployment, else the shared API path. */
async function checkIn(
  account: SiteAccount,
  context: AutoCheckinProviderContext,
): Promise<AutoCheckinProviderOutcome> {
  if (
    !isPersonalWongOrigin(account.site_url) ||
    !(await hasSignedInWongPage())
  ) {
    return await wongGongyiProvider.checkIn(account, context)
  }
  const expectedUserId = normalizeAccountIdentity(account.account_info.id)
  if (!expectedUserId) {
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.ACCOUNT_DATA_MISSING,
    }
  }
  const result = await runOneSite(
    PERSONAL_CHECKIN_SITES.Wong,
    context.protectionBypassExecution,
    normalizeTempWindowRequestSource(context.tempWindowRequestSource),
    expectedUserId,
  )
  return resolvePersonalCheckinOutcome(result.outcome)
}

/** Determine whether this account can check in. */
function getReadiness(account: SiteAccount) {
  // The canonical deployment can sign in with its current browser session;
  // an old or missing access token must not disable that configured account.
  return account.account_info?.id && isPersonalWongOrigin(account.site_url)
    ? ({ ready: true } as const)
    : wongGongyiProvider.getReadiness(account)
}

/**
 * WONG's GET can omit `enabled` or the whole status object; the message is
 * then the only evidence that today's check-in already happened.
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
          directRequestReason: API_DIRECT_REQUEST_REASONS.Passive,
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
    endpoint: AUTO_CHECKIN_USER_CHECKIN_ENDPOINT,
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

export const personalWongGongyiProvider: AutoCheckinProvider = {
  ...wongGongyiProvider,
  getReadiness,
  detect: (context) => detectWithStatusReadback(context, getStatus),
  getStatus,
  checkIn,
}
