import { beforeEach, expect, it, vi } from "vitest"

import { getSiteTypeCapabilities } from "~/services/apiAdapters/registry"
import { API_DIRECT_REQUEST_REASONS } from "~/services/apiTransport/type"
import { IMAGE_REWARD_SITES } from "~/services/checkin/imageRewards/protocol"
import { readImageRewardSession } from "~/services/checkin/imageRewards/readSession"
import { PERSONAL_IMAGE_REWARD_SITES } from "~/services/personalSites/sites"
import { AuthTypeEnum } from "~/types"
import { buildCheckInConfig } from "~~/tests/test-utils/checkIn"

vi.mock("~/services/checkin/imageRewards/readSession", () => ({
  readImageRewardSession: vi.fn(),
}))
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(readImageRewardSession).mockResolvedValue({
    userId: "user-1",
    username: "test",
    checked: true,
    enabled: true,
  })
})
it.each(
  Object.keys(
    PERSONAL_IMAGE_REWARD_SITES,
  ) as (keyof typeof PERSONAL_IMAGE_REWARD_SITES)[],
)(
  "%s classifies its native rewards as unsupported USD/usage statistics",
  async (site) => {
    const capabilities = getSiteTypeCapabilities(site)
    const request = {
      directRequestReason: API_DIRECT_REQUEST_REASONS.Passive,
      baseUrl: IMAGE_REWARD_SITES[site].origin,
      auth: {
        authType:
          site === "flowrealm" ? AuthTypeEnum.AccessToken : AuthTypeEnum.None,
        userId: "user-1",
        accessToken: "test-only-token",
      },
      checkIn: buildCheckInConfig(),
    }
    const data = await capabilities.account!.data!.fetchData(request)
    expect(data.quota).toBe(0)
    expect(
      Object.values(data.todayStatsAvailability!).every(
        (stat) =>
          stat.status === "unavailable" && stat.reason === "unsupported",
      ),
    ).toBe(true)
    expect(capabilities.account?.keyResourceManagement).toBeUndefined()
    expect(capabilities.managedSites).toBeUndefined()
    expect(readImageRewardSession).toHaveBeenCalledWith(
      site,
      "user-1",
      "test-only-token",
    )
    const refresh = await capabilities.account!.refresh!.refreshAccount(request)
    expect(refresh.success).toBe(true)
  },
)
it("rejects another origin before credential use", async () => {
  const c = getSiteTypeCapabilities("flowrealm")
  await expect(
    c.account!.data!.fetchData({
      directRequestReason: API_DIRECT_REQUEST_REASONS.Passive,
      baseUrl: "https://other.example",
      auth: {
        authType: AuthTypeEnum.AccessToken,
        userId: "user-1",
        accessToken: "test-only-token",
      },
      checkIn: buildCheckInConfig(),
    }),
  ).rejects.toThrow("origin_mismatch")
  expect(readImageRewardSession).not.toHaveBeenCalled()
})
