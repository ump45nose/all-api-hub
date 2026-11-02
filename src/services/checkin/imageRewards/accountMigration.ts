import {
  AUTO_CHECKIN_METHOD_IDS,
  CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES,
  CHECK_IN_METHOD_DETECTION_OUTCOMES,
  CHECK_IN_SELECTION_MODES,
} from "~/constants/checkIn"
import { DEFAULT_USD_TO_CNY_RATE } from "~/constants/money"
import { RuntimeActionIds } from "~/constants/runtimeActions"
import { SITE_TYPES } from "~/constants/siteType"
import { accountConfigStore } from "~/services/accounts/accountStorage/accountConfigStore"
import { createPersistedSiteAccount } from "~/services/accounts/editing/accountDefaults"
import { createUnsupportedTodayStatsAvailability } from "~/services/accounts/metrics/accountTodayStats"
import { AuthTypeEnum, SiteHealthStatus } from "~/types"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { getLocalStorageValues, setLocalStorage } from "~/utils/browser/storage"
import { safeRandomUUID } from "~/utils/core/identifier"

import { IMAGE_REWARD_SITES, type ImageRewardObservation } from "./protocol"
import { ensureImageRewardReceiver, findImageRewardTab } from "./provider"

const IMPORT_KEY = "imageRewardAccountsImportedV1"
const TARGETS = [
  {
    site: "songbey",
    siteType: SITE_TYPES.SONGBEY,
    methodId: AUTO_CHECKIN_METHOD_IDS.SongbeyBrowserCheckIn,
    name: "Songbey 生图",
  },
  {
    site: "flowrealm",
    siteType: SITE_TYPES.FLOWREALM,
    methodId: AUTO_CHECKIN_METHOD_IDS.FlowRealmBrowserCheckIn,
    name: "流光绘境",
  },
  {
    site: "lupi",
    siteType: SITE_TYPES.LUPI,
    methodId: AUTO_CHECKIN_METHOD_IDS.LupiBrowserCheckIn,
    name: "噜皮生图",
  },
] as const

/**
 * Authorized local migration from the three user-selected logged-in pages.
 * Existing accounts/settings are preserved; never run a claim during import.
 */
export async function importImageRewardAccounts() {
  if ((await getLocalStorageValues(IMPORT_KEY))[IMPORT_KEY] === true) return
  let complete = true
  for (const target of TARGETS) {
    const origin = IMAGE_REWARD_SITES[target.site].origin
    const tab = await findImageRewardTab(target.site)
    if (tab?.id == null) {
      complete = false
      continue
    }
    try {
      await ensureImageRewardReceiver(tab.id)
      const response = await sendTabMessageWithRetry<{
        success?: boolean
        observation?: ImageRewardObservation
        accessToken?: string
      }>(
        tab.id,
        {
          action: RuntimeActionIds.ContentImportImageRewardSession,
          site: target.site,
        },
        { maxAttempts: 1 },
      )
      if (
        !response.success ||
        !response.observation ||
        (target.site === "flowrealm" && !response.accessToken)
      ) {
        complete = false
        continue
      }
      const session = response.observation
      await accountConfigStore.mutate((config) => {
        if (
          config.accounts.some(
            (account) =>
              account.site_type === target.siteType &&
              account.site_url === origin,
          )
        )
          return { changed: false, result: undefined }
        const now = Date.now()
        config.accounts.push(
          createPersistedSiteAccount({
            id: safeRandomUUID("image-reward"),
            now,
            account: {
              site_name: target.name,
              site_url: origin,
              site_type: target.siteType,
              exchange_rate: DEFAULT_USD_TO_CNY_RATE,
              notes:
                "每日免费签到。积分不计入美元余额；登录过期后需重新登录站点。",
              tagIds: [],
              disabled: false,
              excludeFromTotalBalance: true,
              excludeFromTodayIncome: true,
              health: { status: SiteHealthStatus.Unknown },
              authType:
                target.site === "flowrealm"
                  ? AuthTypeEnum.AccessToken
                  : AuthTypeEnum.None,
              account_info: {
                id: session.userId,
                username: session.username,
                access_token: response.accessToken ?? "",
                quota: 0,
                todayStatsAvailability:
                  createUnsupportedTodayStatsAvailability(),
                today_prompt_tokens: 0,
                today_completion_tokens: 0,
                today_quota_consumption: 0,
                today_requests_count: 0,
                today_income: 0,
              },
              last_sync_time: 0,
              checkIn: {
                automaticExecutionEnabled: true,
                selection: {
                  mode: CHECK_IN_SELECTION_MODES.Manual,
                  methodId: target.methodId,
                },
                methodKnowledge: {
                  methods: {
                    [target.methodId]: {
                      detection: {
                        outcome: CHECK_IN_METHOD_DETECTION_OUTCOMES.Matched,
                        evidence: {
                          source:
                            CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES.Probe,
                          observedAt: now,
                        },
                      },
                    },
                  },
                },
              },
            },
          }),
        )
        return { changed: true, result: undefined }
      })
    } catch {
      complete = false
    }
  }
  if (complete) await setLocalStorage({ [IMPORT_KEY]: true })
}
