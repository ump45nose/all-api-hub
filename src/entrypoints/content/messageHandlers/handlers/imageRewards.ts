import { RuntimeActionIds } from "~/constants/runtimeActions"
import {
  claimImageReward,
  createPageImageRewardContext,
  inspectImageReward,
  isImageRewardSite,
} from "~/services/checkin/imageRewards/protocol"

/** Requests come from our extension runtime; credentials remain site-bound. */
export function handleImageReward(
  request: {
    action: string
    site?: unknown
    expectedUserId?: string
    accessToken?: string
  },
  sendResponse: (value: unknown) => void,
) {
  if (request.action === RuntimeActionIds.ContentImageRewardReady) {
    sendResponse({ ready: true, protocolVersion: 1 })
    return true
  }
  if (!isImageRewardSite(request.site)) {
    sendResponse({ success: false, error: "origin_mismatch" })
    return true
  }
  const site = request.site
  const context = createPageImageRewardContext(site, request)
  void (async () => {
    if (request.action === RuntimeActionIds.ContentClaimImageReward)
      return { success: true, outcome: await claimImageReward(site, context) }
    const observation = await inspectImageReward(site, context)
    // Credentials are returned only for the explicit local account import.
    return {
      success: true,
      observation,
      ...(request.action === RuntimeActionIds.ContentImportImageRewardSession &&
      context.accessToken
        ? { accessToken: context.accessToken }
        : {}),
    }
  })()
    .then(sendResponse)
    .catch((error: unknown) =>
      sendResponse({
        success: false,
        error:
          error instanceof Error &&
          [
            "identity_mismatch",
            "authentication_required",
            "origin_mismatch",
            "source_blocked",
          ].includes(error.message)
            ? error.message
            : "status_unavailable",
      }),
    )
  return true
}
