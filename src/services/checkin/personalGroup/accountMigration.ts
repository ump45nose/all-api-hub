import {
  AUTO_CHECKIN_METHOD_IDS,
  CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES,
  CHECK_IN_METHOD_DETECTION_OUTCOMES,
  CHECK_IN_SELECTION_MODES,
} from "~/constants/checkIn"
import { DEFAULT_USD_TO_CNY_RATE } from "~/constants/money"
import { SITE_TYPES, type AccountSiteType } from "~/constants/siteType"
import { accountConfigStore } from "~/services/accounts/accountStorage/accountConfigStore"
import { createPersistedSiteAccount } from "~/services/accounts/editing/accountDefaults"
import {
  PERSONAL_CHECKIN_PAGES,
  PERSONAL_CHECKIN_SITES,
  type PersonalCheckinSite,
} from "~/services/checkin/personalGroup/siteActions"
import { AuthTypeEnum, SiteHealthStatus } from "~/types"
import type { CheckInMethodId } from "~/types/checkIn"
import { getLocalStorageValues, setLocalStorage } from "~/utils/browser/storage"
import { safeRandomUUID } from "~/utils/core/identifier"

const MIGRATION_KEY = "personalCheckinSiteAccountsSeededV1"
const WINDHUB_MIGRATION_KEY = "windhubCheckinAccountSeededV1"
const DDCAT_MIGRATION_KEY = "ddcatCheckinAccountSeededV1"

const hasOrigin = (url: string, origin: string): boolean => {
  try {
    return new URL(url).origin === origin
  } catch {
    return false
  }
}

/** Initial data migration only. The scheduler uses saved account settings. */
const INITIAL_BROWSER_ACCOUNTS: Array<{
  site: PersonalCheckinSite
  siteType: AccountSiteType
  methodId: CheckInMethodId
  name: string
}> = [
  {
    site: PERSONAL_CHECKIN_SITES.WisArt,
    siteType: SITE_TYPES.WISART,
    methodId: AUTO_CHECKIN_METHOD_IDS.WisArtBrowserCheckIn,
    name: "智画创",
  },
  {
    site: PERSONAL_CHECKIN_SITES.Pipi,
    siteType: SITE_TYPES.PIPI,
    methodId: AUTO_CHECKIN_METHOD_IDS.PipiBrowserCheckIn,
    name: "皮皮智绘",
  },
  {
    site: PERSONAL_CHECKIN_SITES.XiaoBai,
    siteType: SITE_TYPES.XIAOBAI_BROWSER,
    methodId: AUTO_CHECKIN_METHOD_IDS.XiaobaiBrowserCheckIn,
    name: "小白Code 浏览器签到",
  },
  {
    site: PERSONAL_CHECKIN_SITES.Fengwind,
    siteType: SITE_TYPES.FENGWIND_WELFARE,
    methodId: AUTO_CHECKIN_METHOD_IDS.FengwindBrowserCheckIn,
    name: "Fengwind API 福利站",
  },
  {
    site: PERSONAL_CHECKIN_SITES.LuckyG,
    siteType: SITE_TYPES.LUCKYG,
    methodId: AUTO_CHECKIN_METHOD_IDS.LuckyGFreeDraw,
    name: "luckyg 免费转盘",
  },
]

const WINDHUB_BROWSER_ACCOUNT = {
  site: PERSONAL_CHECKIN_SITES.Windhub,
  siteType: SITE_TYPES.WINDHUB,
  methodId: AUTO_CHECKIN_METHOD_IDS.WindhubBrowserCheckIn,
  name: "Windhub",
} as const

const DDCAT_BROWSER_ACCOUNT = {
  site: PERSONAL_CHECKIN_SITES.Ddcat,
  siteType: SITE_TYPES.DDCAT,
  methodId: AUTO_CHECKIN_METHOD_IDS.DdcatBrowserCheckIn,
  name: "影策（演示站）",
} as const

/** Seed personal checkin site accounts. */
export async function seedPersonalCheckinSiteAccounts(): Promise<void> {
  const state = await getLocalStorageValues(MIGRATION_KEY)
  const windhubState = await getLocalStorageValues(WINDHUB_MIGRATION_KEY)
  const ddcatState = await getLocalStorageValues(DDCAT_MIGRATION_KEY)
  const needsInitialMigration = state[MIGRATION_KEY] !== true
  const needsWindhubMigration = windhubState[WINDHUB_MIGRATION_KEY] !== true
  const needsDdcatMigration = ddcatState[DDCAT_MIGRATION_KEY] !== true
  if (!needsInitialMigration && !needsWindhubMigration && !needsDdcatMigration)
    return

  await accountConfigStore.mutate((config) => {
    const now = Date.now()
    let added = 0
    const targets = [
      ...(needsInitialMigration ? INITIAL_BROWSER_ACCOUNTS : []),
      ...(needsWindhubMigration ? [WINDHUB_BROWSER_ACCOUNT] : []),
      ...(needsDdcatMigration ? [DDCAT_BROWSER_ACCOUNT] : []),
    ]
    for (const target of targets) {
      const origin = new URL(PERSONAL_CHECKIN_PAGES[target.site]).origin
      if (
        config.accounts.some(
          (account) =>
            account.site_type === target.siteType &&
            hasOrigin(account.site_url, origin),
        )
      ) {
        continue
      }

      config.accounts.push(
        createPersistedSiteAccount({
          id: safeRandomUUID("personal-checkin"),
          now,
          account: {
            site_name: target.name,
            site_url: origin,
            site_type: target.siteType,
            health: { status: SiteHealthStatus.Unknown },
            exchange_rate: DEFAULT_USD_TO_CNY_RATE,
            account_info: {
              id: "",
              username: "",
              access_token: "",
              quota: 0,
              today_prompt_tokens: 0,
              today_completion_tokens: 0,
              today_quota_consumption: 0,
              today_requests_count: 0,
              today_income: 0,
            },
            last_sync_time: 0,
            notes: "使用当前浏览器登录会话签到；此账号不保存 API 凭据。",
            tagIds: [],
            disabled: false,
            excludeFromTotalBalance: true,
            excludeFromTodayIncome: true,
            authType: AuthTypeEnum.None,
            checkIn: {
              automaticExecutionEnabled: true,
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
              selection: {
                mode: CHECK_IN_SELECTION_MODES.Manual,
                methodId: target.methodId,
              },
            },
          },
        }),
      )
      added++
    }

    // The existing New API record uses a generic check-in method that may
    // spend non-free wheel chances. The dedicated free-draw account owns it.
    let repaired = 0
    for (const account of needsInitialMigration ? config.accounts : []) {
      if (
        account.site_type === SITE_TYPES.NEW_API &&
        hasOrigin(account.site_url, "https://luckyg.131518.xyz") &&
        account.checkIn?.selection?.methodId ===
          AUTO_CHECKIN_METHOD_IDS.NewApiDailyCheckIn
      ) {
        account.checkIn.automaticExecutionEnabled = false
        repaired++
      }
      if (
        account.site_type === SITE_TYPES.NEW_API &&
        hasOrigin(account.site_url, "https://wzw.pp.ua") &&
        account.checkIn?.selection?.methodId ===
          AUTO_CHECKIN_METHOD_IDS.NewApiDailyCheckIn
      ) {
        account.site_type = SITE_TYPES.WONG_GONGYI
        account.checkIn.selection = {
          mode: CHECK_IN_SELECTION_MODES.Manual,
          methodId: AUTO_CHECKIN_METHOD_IDS.WongGongyiDailyCheckIn,
        }
        account.checkIn.methodKnowledge.methods[
          AUTO_CHECKIN_METHOD_IDS.WongGongyiDailyCheckIn
        ] = {
          detection: {
            outcome: CHECK_IN_METHOD_DETECTION_OUTCOMES.Matched,
            evidence: {
              source: CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES.Probe,
              observedAt: now,
            },
          },
        }
        repaired++
      }
    }

    return { result: undefined, changed: added + repaired > 0 }
  })
  await setLocalStorage({
    [MIGRATION_KEY]: true,
    [WINDHUB_MIGRATION_KEY]: true,
    [DDCAT_MIGRATION_KEY]: true,
  })
}
