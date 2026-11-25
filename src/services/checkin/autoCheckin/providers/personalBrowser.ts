import {
  CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES,
  CHECK_IN_METHOD_DETECTION_OUTCOMES,
  CHECK_IN_PROVIDER_READINESS_REASONS,
} from "~/constants/checkIn"
import { SITE_TYPES } from "~/constants/siteType"
import { normalizeAccountIdentity } from "~/services/accounts/identity/accountIdentity"
import { runOneSite } from "~/services/checkin/personalGroup/runner"
import {
  PERSONAL_CHECKIN_SITES,
  type PersonalCheckinOutcome,
  type PersonalCheckinResult,
  type PersonalCheckinSite,
} from "~/services/checkin/personalGroup/siteActions"
import { PERSONAL_BROWSER_CHECKIN_SITES } from "~/services/personalSites/sites"
import type { SiteAccount } from "~/types"
import {
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
} from "~/types/autoCheckin"
import { getLocalStorageValues, setLocalStorage } from "~/utils/browser/storage"
import { formatLocalDayKey } from "~/utils/core/dayKey"

import type { AutoCheckinProvider } from "./contracts"
import type { AutoCheckinProviderOutcome } from "./types"

/** Matches configured site. */
function matchesConfiguredSite(
  account: SiteAccount,
  site: PersonalCheckinSite,
) {
  const config = PERSONAL_BROWSER_CHECKIN_SITES[site]
  const allowedOrigins: readonly string[] =
    "checkInOrigin" in config
      ? [config.origin, config.checkInOrigin]
      : [config.origin]
  try {
    return (
      (account.site_type === config.siteType ||
        (site === PERSONAL_CHECKIN_SITES.Windhub &&
          account.site_type === SITE_TYPES.NEW_API)) &&
      allowedOrigins.includes(new URL(account.site_url).origin)
    )
  } catch {
    return false
  }
}

type FreeDrawAttempt = {
  day: string
  outcome: PersonalCheckinResult["outcome"] | "started"
}

/** Get free draw attempt. */
async function getFreeDrawAttempt(
  accountId: string,
): Promise<FreeDrawAttempt | null> {
  const key = `personalFreeDrawAttemptV1:${accountId}`
  const stored = await getLocalStorageValues(key)
  const value = stored[key]
  return value && typeof value === "object" ? (value as FreeDrawAttempt) : null
}

/** Save free draw attempt. */
async function saveFreeDrawAttempt(
  accountId: string,
  attempt: FreeDrawAttempt,
): Promise<void> {
  await setLocalStorage({
    [`personalFreeDrawAttemptV1:${accountId}`]: attempt,
  })
}

/** Maps a signed-in page action result to the scheduler's check-in outcome. */
export function resolvePersonalCheckinOutcome(
  outcome: PersonalCheckinOutcome,
): AutoCheckinProviderOutcome {
  switch (outcome) {
    case "success":
      return { status: CHECKIN_RESULT_STATUS.SUCCESS }
    case "already_checked":
      return { status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED }
    case "balance_threshold":
      return {
        status: CHECKIN_RESULT_STATUS.SKIPPED,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.BALANCE_THRESHOLD,
      }
    case "site_ineligible":
      return {
        status: CHECKIN_RESULT_STATUS.SKIPPED,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.SITE_INELIGIBLE,
      }
    case "verification_required":
      return {
        status: CHECKIN_RESULT_STATUS.FAILED,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED,
      }
    case "authentication_required":
      return {
        status: CHECKIN_RESULT_STATUS.FAILED,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.AUTHENTICATION_REQUIRED,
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

/** Each registered site type runs only when an enabled account selected it. */
export function createPersonalBrowserProvider(
  site: PersonalCheckinSite,
): AutoCheckinProvider {
  return {
    getReadiness(account) {
      return matchesConfiguredSite(account, site) &&
        (account.site_type !== SITE_TYPES.NEW_API ||
          !!normalizeAccountIdentity(account.account_info?.id))
        ? { ready: true }
        : {
            ready: false,
            reason: CHECK_IN_PROVIDER_READINESS_REASONS.AccountDataMissing,
          }
    },
    async detect(context) {
      const account = context.account
      return account && matchesConfiguredSite(account, site)
        ? {
            outcome: CHECK_IN_METHOD_DETECTION_OUTCOMES.Matched,
            evidence: {
              source: CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES.Probe,
              observedAt: context.observedAt,
            },
          }
        : {
            outcome: CHECK_IN_METHOD_DETECTION_OUTCOMES.Unsupported,
            evidence: {
              source: CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES.Probe,
              observedAt: context.observedAt,
            },
          }
    },
    async checkIn(account, context) {
      if (!matchesConfiguredSite(account as SiteAccount, site)) {
        return {
          status: CHECKIN_RESULT_STATUS.FAILED,
          reasonCode: AUTO_CHECKIN_SKIP_REASON.ACCOUNT_DATA_MISSING,
        }
      }
      const isFreeDraw = site === PERSONAL_CHECKIN_SITES.LuckyG
      const accountId = account.id
      if (isFreeDraw && !accountId) {
        return {
          status: CHECKIN_RESULT_STATUS.FAILED,
          reasonCode: AUTO_CHECKIN_SKIP_REASON.ACCOUNT_DATA_MISSING,
        }
      }
      if (isFreeDraw) {
        const previous = await getFreeDrawAttempt(accountId!)
        if (
          previous?.day === formatLocalDayKey() &&
          previous.outcome !== "unavailable" &&
          previous.outcome !== "authentication_required"
        ) {
          return previous.outcome === "success" ||
            previous.outcome === "already_checked"
            ? { status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED }
            : {
                status: CHECKIN_RESULT_STATUS.UNCERTAIN,
                reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
              }
        }
        // Persist before browser dispatch. A service-worker restart must not
        // consume another chance after an interrupted response.
        await saveFreeDrawAttempt(accountId!, {
          day: formatLocalDayKey(),
          outcome: "started",
        })
      }
      const result = await runOneSite(
        site,
        context.protectionBypassExecution,
        context.tempWindowRequestSource,
        "site_type" in account && account.site_type === SITE_TYPES.NEW_API
          ? normalizeAccountIdentity(account.account_info?.id) ?? undefined
          : undefined,
        site === PERSONAL_CHECKIN_SITES.Keungliang && "site_type" in account
          ? account.account_info.username
          : undefined,
      )
      if (isFreeDraw) {
        await saveFreeDrawAttempt(accountId!, {
          day: formatLocalDayKey(),
          outcome: result.outcome,
        })
      }
      return resolvePersonalCheckinOutcome(result.outcome)
    },
  }
}
