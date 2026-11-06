import {
  CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES,
  CHECK_IN_METHOD_DETECTION_OUTCOMES,
  CHECK_IN_SELECTION_MODES,
} from "~/constants/checkIn"
import { DEFAULT_USD_TO_CNY_RATE } from "~/constants/money"
import { createPersistedSiteAccount } from "~/services/accounts/editing/accountDefaults"
import { SiteHealthStatus, type SiteAccount } from "~/types"
import type { CheckInMethodId } from "~/types/checkIn"
import { safeRandomUUID } from "~/utils/core/identifier"

/**
 * Builds a one-time seeded check-in account: its method is manually selected
 * and its native rewards stay out of the USD totals.
 */
export function createPersonalCheckinAccount(params: {
  idPrefix: string
  now: number
  siteName: string
  siteUrl: string
  siteType: SiteAccount["site_type"]
  methodId: CheckInMethodId
  authType: SiteAccount["authType"]
  notes: string
  identity: Pick<
    SiteAccount["account_info"],
    "id" | "username" | "access_token" | "todayStatsAvailability"
  >
}): SiteAccount {
  const { now, methodId } = params
  return createPersistedSiteAccount({
    id: safeRandomUUID(params.idPrefix),
    now,
    account: {
      site_name: params.siteName,
      site_url: params.siteUrl,
      site_type: params.siteType,
      health: { status: SiteHealthStatus.Unknown },
      exchange_rate: DEFAULT_USD_TO_CNY_RATE,
      account_info: {
        ...params.identity,
        quota: 0,
        today_prompt_tokens: 0,
        today_completion_tokens: 0,
        today_quota_consumption: 0,
        today_requests_count: 0,
        today_income: 0,
      },
      last_sync_time: 0,
      notes: params.notes,
      tagIds: [],
      disabled: false,
      excludeFromTotalBalance: true,
      excludeFromTodayIncome: true,
      authType: params.authType,
      checkIn: {
        automaticExecutionEnabled: true,
        methodKnowledge: {
          methods: {
            [methodId]: {
              detection: {
                outcome: CHECK_IN_METHOD_DETECTION_OUTCOMES.Matched,
                evidence: {
                  source: CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES.Probe,
                  observedAt: now,
                },
              },
            },
          },
        },
        selection: { mode: CHECK_IN_SELECTION_MODES.Manual, methodId },
      },
    },
  })
}
