import {
  CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES,
  CHECK_IN_METHOD_DETECTION_OUTCOMES,
  CHECK_IN_PROVIDER_READINESS_REASONS,
} from "~/constants/checkIn"
import { SITE_TYPES, type AccountSiteType } from "~/constants/siteType"
import {
  getLastPersonalGroupCheckinRun,
  runOneSite,
} from "~/services/checkin/personalGroup/runner"
import {
  PERSONAL_CHECKIN_PAGES,
  PERSONAL_CHECKIN_SITES,
  type PersonalCheckinResult,
  type PersonalCheckinSite,
} from "~/services/checkin/personalGroup/siteActions"
import type { SiteAccount } from "~/types"
import {
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
} from "~/types/autoCheckin"
import { getLocalStorageValues, setLocalStorage } from "~/utils/browser/storage"
import { formatLocalDayKey } from "~/utils/core/dayKey"

import type { AutoCheckinProvider } from "./contracts"

const PERSONAL_BROWSER_SITE_TYPES: Record<
  PersonalCheckinSite,
  AccountSiteType
> = {
  [PERSONAL_CHECKIN_SITES.Wong]: SITE_TYPES.WONG_GONGYI,
  [PERSONAL_CHECKIN_SITES.Windhub]: SITE_TYPES.WINDHUB,
  [PERSONAL_CHECKIN_SITES.WisArt]: SITE_TYPES.WISART,
  [PERSONAL_CHECKIN_SITES.Pipi]: SITE_TYPES.PIPI,
  [PERSONAL_CHECKIN_SITES.XiaoBai]: SITE_TYPES.XIAOBAI_BROWSER,
  [PERSONAL_CHECKIN_SITES.Fengwind]: SITE_TYPES.FENGWIND_WELFARE,
  [PERSONAL_CHECKIN_SITES.LuckyG]: SITE_TYPES.LUCKYG,
  [PERSONAL_CHECKIN_SITES.Ddcat]: SITE_TYPES.DDCAT,
}

/** Matches configured site. */
function matchesConfiguredSite(
  account: SiteAccount,
  site: PersonalCheckinSite,
) {
  try {
    return (
      account.site_type === PERSONAL_BROWSER_SITE_TYPES[site] &&
      new URL(account.site_url).origin ===
        new URL(PERSONAL_CHECKIN_PAGES[site]).origin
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

/** Each registered site type runs only when an enabled account selected it. */
export function createPersonalBrowserProvider(
  site: PersonalCheckinSite,
): AutoCheckinProvider {
  return {
    getReadiness(account) {
      return matchesConfiguredSite(account, site)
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
      // Carry over today's result from the old fixed-list runner. In
      // particular, a free draw with an uncertain response must not replay.
      const legacyRun = await getLastPersonalGroupCheckinRun()
      const legacyResult =
        legacyRun?.day === formatLocalDayKey()
          ? legacyRun.results.find((item) => item.site === site)
          : undefined
      if (
        legacyResult?.outcome === "success" ||
        legacyResult?.outcome === "already_checked"
      ) {
        return { status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED }
      }
      if (legacyResult?.outcome === "uncertain") {
        return {
          status: CHECKIN_RESULT_STATUS.UNCERTAIN,
          reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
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
        if (previous?.day === formatLocalDayKey()) {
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
      )
      if (isFreeDraw) {
        await saveFreeDrawAttempt(accountId!, {
          day: formatLocalDayKey(),
          outcome: result.outcome,
        })
      }
      switch (result.outcome) {
        case "success":
          return { status: CHECKIN_RESULT_STATUS.SUCCESS }
        case "already_checked":
          return { status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED }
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
    },
  }
}
