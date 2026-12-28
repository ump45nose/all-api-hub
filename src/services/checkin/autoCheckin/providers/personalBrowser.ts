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
  type PersonalCheckinSite,
} from "~/services/checkin/personalGroup/siteActions"
import { PERSONAL_BROWSER_CHECKIN_SITES } from "~/services/personalSites/sites"
import type { SiteAccount } from "~/types"
import {
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
} from "~/types/autoCheckin"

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
      account.site_type === config.siteType &&
      allowedOrigins.includes(new URL(account.site_url).origin)
    )
  } catch {
    return false
  }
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
      const result = await runOneSite(
        site,
        context.protectionBypassExecution,
        context.tempWindowRequestSource,
        "site_type" in account && account.site_type === SITE_TYPES.NEW_API
          ? (normalizeAccountIdentity(account.account_info?.id) ?? undefined)
          : undefined,
        site === PERSONAL_CHECKIN_SITES.Keungliang && "site_type" in account
          ? account.account_info.username
          : undefined,
      )
      return resolvePersonalCheckinOutcome(result.outcome)
    },
  }
}
