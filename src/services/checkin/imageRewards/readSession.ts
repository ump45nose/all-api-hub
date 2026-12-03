import { RuntimeActionIds } from "~/constants/runtimeActions"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { getAllTabs } from "~/utils/browser/tabs"

import {
  IMAGE_REWARD_SITES,
  inspectImageReward,
  type ImageRewardObservation,
  type ImageRewardSite,
} from "./protocol"

/** Finds the user's normal-profile page for this site without changing it. */
export async function findImageRewardTab(site: ImageRewardSite) {
  const origin = IMAGE_REWARD_SITES[site].origin
  return (await getAllTabs()).find((tab) => {
    try {
      return (
        tab.id != null &&
        tab.incognito !== true &&
        new URL(tab.url ?? "").origin === origin
      )
    } catch {
      return false
    }
  })
}

/** Passive reads never open/reload/focus a tab or renew a credential. */
export async function readImageRewardSession(
  site: ImageRewardSite,
  expectedUserId?: string,
  accessToken?: string,
  signal?: AbortSignal,
): Promise<ImageRewardObservation> {
  if (signal?.aborted) throw new Error("status_unavailable")
  const tab = await findImageRewardTab(site)
  if (tab?.id == null) {
    // Image Playground's status requires the site's active page session. A
    // passive read without that page cannot determine whether it is signed in.
    if (site === "imagePlayground") throw new Error("status_unavailable")
    return inspectImageReward(site, {
      origin: IMAGE_REWARD_SITES[site].origin,
      fetcher: (input, init) => fetch(input, init),
      expectedUserId,
      accessToken,
      signal,
    })
  }
  const response = await sendTabMessageWithRetry<{
    success?: boolean
    observation?: ImageRewardObservation
    error?: string
  }>(
    tab.id,
    {
      action: RuntimeActionIds.ContentInspectImageReward,
      site,
      expectedUserId,
      accessToken,
    },
    { maxAttempts: 1 },
  )
  if (signal?.aborted) throw new Error("status_unavailable")
  if (!response.success || !response.observation)
    throw new Error(response.error ?? "status_unavailable")
  return response.observation
}
