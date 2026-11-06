import {
  createPageImageRewardContext,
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
      const context = createPageImageRewardContext(siteTypeHint)
      const observation = await inspectImageReward(siteTypeHint, context)
      if (siteTypeHint === "flowrealm" && !context.accessToken) return null
      return {
        userId: observation.userId,
        user: { id: observation.userId, username: observation.username },
        siteTypeHint,
        accessToken: context.accessToken,
      }
    } catch {
      return null
    }
  },
}
