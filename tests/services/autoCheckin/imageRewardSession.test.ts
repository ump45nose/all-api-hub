import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  claimImageReward,
  inspectImageReward,
} from "~/services/checkin/imageRewards/protocol"
import { readImageRewardSession } from "~/services/checkin/imageRewards/readSession"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { getAllTabs } from "~/utils/browser/tabs"

vi.mock("~/utils/browser/tabs", () => ({ getAllTabs: vi.fn() }))
vi.mock("~/utils/browser/runtimeMessages", () => ({
  sendTabMessageWithRetry: vi.fn(),
}))

const origin = "https://image.oaichat.cc"
const userId = "fixture-user"
const tab = { id: 1, url: origin, incognito: false } as browser.tabs.Tab
const observation = {
  userId,
  username: "Example user",
  checked: false,
  enabled: true,
}

beforeEach(() => vi.resetAllMocks())
afterEach(() => vi.unstubAllGlobals())

describe("Image Playground passive session observation", () => {
  it.each([{ tabs: [] }, { tabs: [{ ...tab, incognito: true }] }])(
    "reports unavailable status without a normal-profile page (%j)",
    async ({ tabs }) => {
      vi.mocked(getAllTabs).mockResolvedValue(tabs)
      const fetch = vi.fn()
      vi.stubGlobal("fetch", fetch)

      await expect(
        readImageRewardSession("imagePlayground", userId),
      ).rejects.toThrow("status_unavailable")
      expect(fetch).not.toHaveBeenCalled()
      expect(sendTabMessageWithRetry).not.toHaveBeenCalled()
    },
  )

  it("preserves an explicitly observed authentication failure", async () => {
    vi.mocked(getAllTabs).mockResolvedValue([tab])
    vi.mocked(sendTabMessageWithRetry).mockResolvedValue({
      success: false,
      error: "authentication_required",
    })

    await expect(
      readImageRewardSession("imagePlayground", userId),
    ).rejects.toThrow("authentication_required")
  })

  it("reads a matching session when its page is available again", async () => {
    vi.mocked(getAllTabs).mockResolvedValue([tab])
    vi.mocked(sendTabMessageWithRetry).mockResolvedValue({
      success: true,
      observation,
    })

    await expect(
      readImageRewardSession("imagePlayground", userId),
    ).resolves.toEqual(observation)
    expect(sendTabMessageWithRetry).toHaveBeenCalledExactlyOnceWith(
      tab.id,
      expect.objectContaining({
        site: "imagePlayground",
        expectedUserId: userId,
      }),
      { maxAttempts: 1 },
    )
  })

  it("retains the direct read for an image site that supports it", async () => {
    vi.mocked(getAllTabs).mockResolvedValue([])
    const fetch = vi
      .fn()
      .mockResolvedValue(
        Response.json({
          id: userId,
          username: "Example user",
          checked_in_today: true,
          enabled: true,
        }),
      )
    vi.stubGlobal("fetch", fetch)

    await expect(readImageRewardSession("lupi", userId)).resolves.toMatchObject(
      {
        userId,
        checked: true,
      },
    )
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe("Image Playground account-bound status and claim", () => {
  const status = (id: string | null, checked: boolean) =>
    Response.json({
      user_id: id,
      identity: "Example user",
      user_daily_checkin_completed: checked,
    })

  const context = (fetcher: typeof fetch) => ({
    origin,
    expectedUserId: userId,
    imagePlaygroundSession: "synthetic-session",
    fetcher,
  })

  it.each([
    [null, "authentication_required"],
    ["different-user", "identity_mismatch"],
  ])("rejects a nonmatching identity before claim (%s)", async (id, error) => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(status(id, false))

    await expect(
      claimImageReward("imagePlayground", context(fetch)),
    ).rejects.toThrow(error)
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `${origin}/api/status`,
      expect.objectContaining({ method: "GET" }),
    )
  })

  it("accepts status only after the expected account is verified", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(status(userId, false))
    await expect(
      inspectImageReward("imagePlayground", context(fetch)),
    ).resolves.toEqual(observation)
  })

  it("does not replay a claim whose acknowledgement was lost", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(status(userId, false))
      .mockRejectedValueOnce(new Error("connection lost"))
      .mockResolvedValueOnce(status(userId, false))

    await expect(
      claimImageReward("imagePlayground", context(fetch)),
    ).resolves.toBe("uncertain")
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual([
      "GET",
      "POST",
      "GET",
    ])
  })
})
