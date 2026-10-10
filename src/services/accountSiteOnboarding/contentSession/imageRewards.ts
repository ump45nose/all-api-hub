import {
  IMAGE_REWARD_SITES,
  inspectImageReward,
  isImageRewardSite,
} from "~/services/checkin/imageRewards/protocol"

import type { ContentSessionExtractor } from "../contracts"

/** Extract only the selected hosted user's existing session, never issue tokens. */
export const imageRewardContentSessionExtractor: ContentSessionExtractor = {
  id: "image-rewards",
  canExtract({ siteTypeHint, url }) {
    if (!isImageRewardSite(siteTypeHint) || !url) return false
    try {
      return new URL(url).origin === IMAGE_REWARD_SITES[siteTypeHint].origin
    } catch {
      return false
    }
  },
  async extract({ siteTypeHint }) {
    if (!isImageRewardSite(siteTypeHint)) return null
    try {
      const token =
        siteTypeHint === "flowrealm"
          ? sessionStorage.getItem("flowrealm-go.authToken") || undefined
          : undefined
      const observation = await inspectImageReward(siteTypeHint, {
        origin: location.origin,
        fetcher: fetch,
        accessToken: token,
      })
      if (siteTypeHint === "flowrealm" && !token) return null
      return {
        userId: observation.userId,
        user: { id: observation.userId, username: observation.username },
        siteTypeHint,
        accessToken: token,
      }
    } catch {
      return null
    }
  },
}
