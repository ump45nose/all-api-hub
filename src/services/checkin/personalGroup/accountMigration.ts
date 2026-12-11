import {
  AUTO_CHECKIN_METHOD_IDS,
  CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES,
  CHECK_IN_METHOD_DETECTION_OUTCOMES,
  CHECK_IN_SELECTION_MODES,
} from "~/constants/checkIn"
import { SITE_TYPES } from "~/constants/siteType"
import { accountConfigStore } from "~/services/accounts/accountStorage/accountConfigStore"
import { PERSONAL_CHECKIN_SITES } from "~/services/checkin/personalGroup/siteActions"
import { createPersonalCheckinAccount } from "~/services/personalSites/accountSeed"
import { PERSONAL_BROWSER_CHECKIN_SITES } from "~/services/personalSites/sites"
import { AuthTypeEnum } from "~/types"
import { getLocalStorageValues, setLocalStorage } from "~/utils/browser/storage"

const MIGRATION_KEY = "personalCheckinSiteAccountsSeededV1"

const hasOrigin = (url: string, origin: string): boolean => {
  try {
    return new URL(url).origin === origin
  } catch {
    return false
  }
}

/** Initial data migration only. The scheduler uses saved account settings. */
const INITIAL_BROWSER_SITES = [
  PERSONAL_CHECKIN_SITES.WisArt,
  PERSONAL_CHECKIN_SITES.Pipi,
  PERSONAL_CHECKIN_SITES.XiaoBai,
  PERSONAL_CHECKIN_SITES.Fengwind,
] as const

/** Seed personal checkin site accounts. */
export async function seedPersonalCheckinSiteAccounts(): Promise<void> {
  const state = await getLocalStorageValues(MIGRATION_KEY)
  const needsInitialMigration = state[MIGRATION_KEY] !== true
  if (!needsInitialMigration) return

  await accountConfigStore.mutate((config) => {
    const now = Date.now()
    let added = 0
    for (const site of INITIAL_BROWSER_SITES) {
      const target = PERSONAL_BROWSER_CHECKIN_SITES[site]
      if (
        config.accounts.some(
          (account) =>
            account.site_type === target.siteType &&
            hasOrigin(account.site_url, target.origin),
        )
      ) {
        continue
      }

      config.accounts.push(
        createPersonalCheckinAccount({
          idPrefix: "personal-checkin",
          now,
          siteName: target.displayName,
          siteUrl: target.origin,
          siteType: target.siteType,
          methodId: target.methodId,
          authType: AuthTypeEnum.None,
          notes: "使用当前浏览器登录会话签到；此账号不保存 API 凭据。",
          identity: { id: "", username: "", access_token: "" },
        }),
      )
      added++
    }

    let repaired = 0
    for (const account of needsInitialMigration ? config.accounts : []) {
      if (
        account.site_type === SITE_TYPES.NEW_API &&
        hasOrigin(
          account.site_url,
          PERSONAL_BROWSER_CHECKIN_SITES.wong.origin,
        ) &&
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
  await setLocalStorage({ [MIGRATION_KEY]: true })
}
