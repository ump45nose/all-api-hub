import { RuntimeActionIds } from "~/constants/runtimeActions"
import {
  isPersonalCheckinSite,
  runPersonalSiteCheckin,
} from "~/services/checkin/personalGroup/siteActions"

import { detectCloudflareChallengePage } from "../utils/cloudflareGuard"
import { handleImageReward } from "./imageRewards"

const IMAGE_REWARD_ACTIONS: readonly string[] = [
  RuntimeActionIds.ContentImageRewardReady,
  RuntimeActionIds.ContentInspectImageReward,
  RuntimeActionIds.ContentClaimImageReward,
  RuntimeActionIds.ContentImportImageRewardSession,
]

/** Routes personal-site messages; returns false for every other action. */
export function handlePersonalSiteMessage(
  request: Parameters<typeof handleImageReward>[0],
  sendResponse: (response: unknown) => void,
): boolean {
  if (IMAGE_REWARD_ACTIONS.includes(request.action))
    return handleImageReward(request, sendResponse)
  if (request.action === RuntimeActionIds.ContentPersonalSiteCheckinReady) {
    sendResponse({ ready: true })
    return true
  }
  if (request.action === RuntimeActionIds.ContentRunPersonalSiteCheckin)
    return handleRunPersonalSiteCheckin(request, sendResponse)
  return false
}

/** Runs a site adapter inside the tab's existing authenticated browser session. */
function handleRunPersonalSiteCheckin(
  request: {
    site?: unknown
    expectedUserId?: unknown
    expectedUsername?: unknown
  },
  sendResponse: (response: unknown) => void,
) {
  if (!isPersonalCheckinSite(request.site)) {
    sendResponse({ success: false, error: "Unknown personal check-in site" })
    return true
  }

  const site = request.site
  if (detectCloudflareChallengePage().isChallenge) {
    sendResponse({
      success: true,
      result: { site, outcome: "verification_required" },
    })
    return true
  }

  void runPersonalSiteCheckin(site, {
    origin: window.location.origin,
    document,
    fetcher: (input, init) => fetch(input, init),
    expectedUserId:
      typeof request.expectedUserId === "string"
        ? request.expectedUserId
        : undefined,
    expectedUsername:
      typeof request.expectedUsername === "string"
        ? request.expectedUsername
        : undefined,
  })
    .then((result) => sendResponse({ success: true, result }))
    .catch(() =>
      sendResponse({ success: true, result: { site, outcome: "uncertain" } }),
    )
  return true
}
