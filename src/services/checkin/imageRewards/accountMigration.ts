import { RuntimeActionIds } from "~/constants/runtimeActions"
import { accountConfigStore } from "~/services/accounts/accountStorage/accountConfigStore"
import { createUnsupportedTodayStatsAvailability } from "~/services/accounts/metrics/accountTodayStats"
import { createPersonalCheckinAccount } from "~/services/personalSites/accountSeed"
import { PERSONAL_IMAGE_REWARD_SITES } from "~/services/personalSites/sites"
import { AuthTypeEnum } from "~/types"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { getLocalStorageValues, setLocalStorage } from "~/utils/browser/storage"

import type { ImageRewardObservation } from "./protocol"
import { ensureImageRewardReceiver } from "./provider"
import { findImageRewardTab } from "./readSession"

const IMPORT_KEY = "imageRewardAccountsImportedV1"

/**
 * Authorized local migration from the three user-selected logged-in pages.
 * Existing accounts/settings are preserved; never run a claim during import.
 */
export async function importImageRewardAccounts() {
  if ((await getLocalStorageValues(IMPORT_KEY))[IMPORT_KEY] === true) return
  let complete = true
  for (const site of Object.keys(
    PERSONAL_IMAGE_REWARD_SITES,
  ) as (keyof typeof PERSONAL_IMAGE_REWARD_SITES)[]) {
    const target = PERSONAL_IMAGE_REWARD_SITES[site]
    const tab = await findImageRewardTab(site)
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
          site,
        },
        { maxAttempts: 1 },
      )
      if (
        !response.success ||
        !response.observation ||
        (site === "flowrealm" && !response.accessToken)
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
              account.site_url === target.origin,
          )
        )
          return { changed: false, result: undefined }
        config.accounts.push(
          createPersonalCheckinAccount({
            idPrefix: "image-reward",
            now: Date.now(),
            siteName: target.displayName,
            siteUrl: target.origin,
            siteType: target.siteType,
            methodId: target.methodId,
            authType:
              site === "flowrealm"
                ? AuthTypeEnum.AccessToken
                : AuthTypeEnum.None,
            notes:
              "每日免费签到。积分不计入美元余额；登录过期后需重新登录站点。",
            identity: {
              id: session.userId,
              username: session.username,
              access_token: response.accessToken ?? "",
              todayStatsAvailability: createUnsupportedTodayStatsAvailability(),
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
