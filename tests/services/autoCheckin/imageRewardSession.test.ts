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

  it("classifies an explicit Cloudflare WAF block separately from an expired login", async () => {
    const blocked = new Response(
      "<html><title>Attention Required! | Cloudflare</title><h1>Sorry, you have been blocked</h1></html>",
      { status: 403, headers: { "content-type": "text/html; charset=UTF-8" } },
    )
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(blocked)
    await expect(
      claimImageReward("imagePlayground", context(fetch)),
    ).rejects.toThrow("source_blocked")
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `${origin}/api/status`,
      expect.objectContaining({ method: "GET" }),
    )
  })

  it("keeps a JSON 403 as a rejected login rather than a WAF block", async () => {
    const rejected = new Response('{"message":"invalid token"}', {
      status: 403,
      headers: { "content-type": "application/json" },
    })
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(rejected)
    await expect(
      inspectImageReward("imagePlayground", context(fetch)),
    ).rejects.toThrow("authentication_required")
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

describe("FlowRealm credential selection", () => {
  const flowrealmOrigin = "https://images.aihappy.indevs.in"
  const subject = { id: userId, name: "Example user", role: "user" }
  const authenticatedStatus = (authenticated: boolean) =>
    Response.json({
      authenticated,
      auth_type: authenticated ? "user" : "",
      subject: authenticated ? subject : null,
    })
  const checkin = Response.json({ checked_in: false, enabled: true })

  afterEach(() => vi.unstubAllGlobals())

  const context = (
    fetcher: typeof fetch,
    tokens: { accessToken?: string; fallbackAccessToken?: string },
  ) => ({
    origin: flowrealmOrigin,
    expectedUserId: userId,
    fetcher,
    ...tokens,
  })

  it("prefers the live page token over a retired saved token", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      // A retired saved bearer still answers 200 with authenticated:false.
      .mockResolvedValueOnce(authenticatedStatus(false))
      .mockResolvedValueOnce(authenticatedStatus(true))
      .mockResolvedValueOnce(checkin)

    await expect(
      inspectImageReward(
        "flowrealm",
        context(fetch, {
          accessToken: "live-page-token",
          fallbackAccessToken: "retired-saved-token",
        }),
      ),
    ).resolves.toMatchObject({ userId, checked: false })
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({
      headers: expect.objectContaining({
        Authorization: "Bearer retired-saved-token",
      }),
    })
  })

  it("keeps a live page token when the saved token no longer works", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async (input) =>
        String(input).endsWith("/auth/status")
          ? authenticatedStatus(true)
          : Response.json({ checked_in: false, enabled: true }),
      )

    await expect(
      inspectImageReward(
        "flowrealm",
        context(fetch, {
          accessToken: "live-page-token",
          fallbackAccessToken: "retired-saved-token",
        }),
      ),
    ).resolves.toMatchObject({ userId })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("fails when neither credential authenticates the account", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(authenticatedStatus(false))
      .mockResolvedValueOnce(authenticatedStatus(false))

    await expect(
      inspectImageReward(
        "flowrealm",
        context(fetch, {
          accessToken: "live-page-token",
          fallbackAccessToken: "retired-saved-token",
        }),
      ),
    ).rejects.toThrow("authentication_required")
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

describe("Image Playground provider transport classification", () => {
  const account = {
    id: "account-image-test",
    site_type: "unknown",
    site_url: "https://image.oaichat.cc",
    account_info: { id: "5854", access_token: "" },
  }

  async function classify(message: string): Promise<string | undefined> {
    return (await import("~/services/personalSites/checkInProviders")).PERSONAL_AUTO_CHECKIN_PROVIDERS[
      "image-playground:browser-checkin"
    ].classifyStatusError?.(new Error(message))
  }

  it.each([
    ["source_blocked", "source_unavailable"],
    ["authentication_required", "authentication_required"],
    ["identity_mismatch", "identity_mismatch"],
    ["status_unavailable", "source_unavailable"],
  ] as const)(
    "maps %s without confusing blocked transport and authentication",
    async (message: string, expected: string) => {
      await expect(classify(message)).resolves.toBe(expected)
    },
  )

  it("maps an Image provider status check failing with WAF block to source_unavailable", async () => {
    const { PERSONAL_AUTO_CHECKIN_PROVIDERS } = await import(
      "~/services/personalSites/checkInProviders"
    )
    const provider = PERSONAL_AUTO_CHECKIN_PROVIDERS[
      "image-playground:browser-checkin"
    ]
    expect(provider.getStatus).toBeDefined()
    vi.mocked(getAllTabs).mockResolvedValue([tab])
    vi.mocked(sendTabMessageWithRetry).mockResolvedValue({
      success: false,
      error: "source_blocked",
    })
    const request = {
      account: { ...account } as unknown as Parameters<
        NonNullable<typeof provider.getStatus>
      >[0]["account"],
      observedAt: 200,
    }
    await expect(provider.getStatus!(request)).rejects.toThrow("source_blocked")
    expect(sendTabMessageWithRetry).toHaveBeenCalledOnce()
    expect(getAllTabs).toHaveBeenCalledOnce()
  })
})
