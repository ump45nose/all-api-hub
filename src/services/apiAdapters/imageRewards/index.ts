import {
  AUTO_CHECKIN_METHOD_IDS,
  CHECK_IN_SELECTION_MODES,
} from "~/constants/checkIn"
import { DEFAULT_USD_TO_CNY_RATE } from "~/constants/money"
import { ACCOUNT_SITE_ADAPTER_FAMILIES } from "~/constants/siteType"
import { determineHealthStatus } from "~/services/accounts/accountHealth"
import { createUnsupportedTodayStatsAvailability } from "~/services/accounts/metrics/accountTodayStats"
import { resolveStaticAccountRoutePath } from "~/services/apiAdapters/accountRoutes"
import type { SiteTypeCapabilities } from "~/services/apiAdapters/contracts/siteTypeCapabilities"
import { API_ERROR_CODES, ApiError } from "~/services/apiTransport/errors"
import {
  IMAGE_REWARD_SITES,
  type ImageRewardSite,
} from "~/services/checkin/imageRewards/protocol"
import { readImageRewardSession } from "~/services/checkin/imageRewards/readSession"
import { AuthTypeEnum, SiteHealthStatus } from "~/types"

const NAMES = {
  songbey: "Songbey 生图",
  flowrealm: "流光绘境",
  lupi: "噜皮生图",
}
const METHODS = {
  songbey: AUTO_CHECKIN_METHOD_IDS.SongbeyBrowserCheckIn,
  flowrealm: AUTO_CHECKIN_METHOD_IDS.FlowRealmBrowserCheckIn,
  lupi: AUTO_CHECKIN_METHOD_IDS.LupiBrowserCheckIn,
}

/** Account-only daily rewards; no inference, key, payment or USD balance adapter. */
export function createImageRewardCapabilities(
  site: ImageRewardSite,
): SiteTypeCapabilities {
  const read = async (url: string, userId?: string, token?: string) => {
    if (new URL(url).origin !== IMAGE_REWARD_SITES[site].origin)
      throw new Error("origin_mismatch")
    return readImageRewardSession(site, userId, token)
  }
  return {
    siteType: site,
    family: ACCOUNT_SITE_ADAPTER_FAMILIES.ImageRewards,
    account: {
      refresh: {
        async refreshAccount(request) {
          try {
            await read(
              request.baseUrl,
              request.auth.userId == null
                ? undefined
                : String(request.auth.userId),
              request.auth.accessToken,
            )
            return {
              success: true,
              healthStatus: { status: SiteHealthStatus.Healthy, message: "" },
              data: {
                quota: 0,
                todayStatsAvailability:
                  createUnsupportedTodayStatsAvailability(),
                today_prompt_tokens: 0,
                today_completion_tokens: 0,
                today_quota_consumption: 0,
                today_requests_count: 0,
                today_income: 0,
                checkIn: request.checkIn,
              },
            }
          } catch (error) {
            return {
              success: false,
              healthStatus: determineHealthStatus(error),
            }
          }
        },
      },
      bootstrap: {
        async fetchUserInfo(request) {
          const observation = await read(
            request.baseUrl,
            request.auth.userId == null
              ? undefined
              : String(request.auth.userId),
            request.auth.accessToken,
          )
          return {
            id: observation.userId,
            username: observation.username,
            access_token: request.auth.accessToken ?? null,
          }
        },
        async getOrCreateAccessToken() {
          throw new ApiError(
            "Use the existing website session",
            undefined,
            undefined,
            API_ERROR_CODES.FEATURE_UNSUPPORTED,
          )
        },
        async loadBootstrapFacts() {
          return { displayName: NAMES[site], checkInSupported: true }
        },
        async fetchCheckInSupport() {
          return true
        },
        resolveRoutePath: async (target, route) =>
          resolveStaticAccountRoutePath({ ...target, siteType: site }, route),
      },
      completion: {
        async complete(request, helpers) {
          const token =
            request.detected.accessToken ?? request.existingAccessToken
          if (site === "flowrealm" && !token)
            throw new Error("authentication_required")
          const observation = await read(
            request.url,
            request.detected.userId,
            token,
          )
          const authType =
            site === "flowrealm" ? AuthTypeEnum.AccessToken : AuthTypeEnum.None
          helpers.captureRecoveryData({
            userId: observation.userId,
            username: observation.username,
            authType,
            accessToken: token,
          })
          return {
            userId: observation.userId,
            username: observation.username,
            accessToken: token ?? "",
            siteName: NAMES[site],
            exchangeRate: DEFAULT_USD_TO_CNY_RATE,
            authType,
            checkIn: {
              ...helpers.createInitialCheckInConfig({ supported: true }),
              selection: {
                mode: CHECK_IN_SELECTION_MODES.Manual,
                methodId: METHODS[site],
              },
            },
          }
        },
      },
      data: {
        async fetchData(request) {
          await read(
            request.baseUrl,
            request.auth.userId == null
              ? undefined
              : String(request.auth.userId),
            request.auth.accessToken,
          )
          return {
            quota: 0,
            todayStatsAvailability: createUnsupportedTodayStatsAvailability(),
            today_prompt_tokens: 0,
            today_completion_tokens: 0,
            today_quota_consumption: 0,
            today_requests_count: 0,
            today_income: 0,
            checkIn: request.checkIn,
          }
        },
      },
    },
  }
}
