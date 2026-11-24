import { describe, expect, it, vi } from "vitest"

import {
  claimImageReward,
  IMAGE_REWARD_SITES,
  inspectImageReward,
  type ImageRewardSite,
} from "~/services/checkin/imageRewards/protocol"

function fixture(site: ImageRewardSite, checked = false) {
  const identity: {
    id?: string
    username?: string
    enabled?: boolean
    checked_in_today?: boolean
    user_id?: string
    identity?: string
    user_daily_checkin_completed?: boolean
    authenticated?: boolean
    auth_type?: string
    subject?: { id: string; name: string }
    checkin?: { enabled: boolean; checked_in_today?: boolean }
  } =
    site === "lupi"
      ? {
          id: "user-1",
          username: "test",
          enabled: true,
          checked_in_today: checked,
        }
      : site === "imagePlayground"
        ? {
            user_id: "user-1",
            identity: "test",
            user_daily_checkin_completed: checked,
          }
        : {
            authenticated: true,
            auth_type: "user",
            subject: { id: "user-1", name: "test" },
            checkin: { enabled: true, checked_in_today: checked },
          }
  const status: typeof identity & {
    checked_in?: boolean
    checkin_date?: string
  } =
    site === "flowrealm"
      ? { checked_in: checked, checkin_date: "2026-10-10" }
      : identity
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        if (site === "flowrealm") status.checked_in = true
        else if (site === "imagePlayground")
          identity.user_daily_checkin_completed = true
        else if (site === "lupi") identity.checked_in_today = true
        else identity.checkin!.checked_in_today = true
        return Response.json({ success: true })
      }
      return Response.json(
        String(_url).endsWith("/api/me/checkin") ? status : identity,
      )
    })
  const context = {
    origin: IMAGE_REWARD_SITES[site].origin,
    fetcher,
    expectedUserId: "user-1",
    accessToken: "test-only-session",
    imagePlaygroundSession: "target-origin-session",
  }
  return { identity, status, fetcher, context }
}

for (const site of Object.keys(IMAGE_REWARD_SITES) as ImageRewardSite[]) {
  describe(site, () => {
    it("reads identity and status using GET only", async () => {
      const { context, fetcher } = fixture(site)
      expect(await inspectImageReward(site, context)).toMatchObject({
        userId: "user-1",
        checked: false,
        enabled: true,
      })
      expect(
        fetcher.mock.calls.every(([, init]) => init?.method === "GET"),
      ).toBe(true)
    })
    it("claims once with the deployed request body and verifies independently", async () => {
      const { context, fetcher } = fixture(site)
      expect(await claimImageReward(site, context)).toBe("success")
      const posts = fetcher.mock.calls.filter(
        ([, init]) => init?.method === "POST",
      )
      expect(posts).toHaveLength(1)
      expect(posts[0]![0]).toBe(context.origin + IMAGE_REWARD_SITES[site].claim)
      expect(posts[0]![1]?.body).toBe(site === "flowrealm" ? "{}" : undefined)
      expect(fetcher.mock.calls.at(-1)?.[1]?.method).toBe("GET")
      const headers = posts[0]![1]?.headers as Record<string, string>
      expect(headers.Authorization).toBe(
        site === "flowrealm"
          ? "Bearer test-only-session"
          : site === "imagePlayground"
            ? "Bearer target-origin-session"
            : undefined,
      )
    })
    it("does not repeat an already checked claim", async () => {
      const { context, fetcher } = fixture(site, true)
      expect(await claimImageReward(site, context)).toBe("already_checked")
      expect(
        fetcher.mock.calls.every(([, init]) => init?.method === "GET"),
      ).toBe(true)
    })
    it("rejects other origins and never sends the token", async () => {
      const { context, fetcher } = fixture(site)
      await expect(
        claimImageReward(site, { ...context, origin: "https://other.example" }),
      ).rejects.toThrow("origin_mismatch")
      expect(fetcher).not.toHaveBeenCalled()
    })
    it("rejects a different user before any POST", async () => {
      const { context, fetcher } = fixture(site)
      await expect(
        claimImageReward(site, { ...context, expectedUserId: "other-user" }),
      ).rejects.toThrow("identity_mismatch")
      expect(
        fetcher.mock.calls.every(([, init]) => init?.method === "GET"),
      ).toBe(true)
    })
    it("never submits when status shape is unknown", async () => {
      const { context, fetcher, status } = fixture(site)
      if (site === "flowrealm") delete status.checked_in
      else if (site === "imagePlayground")
        delete status.user_daily_checkin_completed
      else if (site === "lupi") delete status.checked_in_today
      else delete status.checkin!.checked_in_today
      await expect(claimImageReward(site, context)).rejects.toThrow(
        "status_unavailable",
      )
      expect(
        fetcher.mock.calls.every(([, init]) => init?.method === "GET"),
      ).toBe(true)
    })
    it("reconciles a lost POST acknowledgement without replay", async () => {
      const { context, fetcher } = fixture(site)
      const original = fetcher.getMockImplementation()!
      fetcher.mockImplementation(async (url, init) => {
        const response = await original(url, init)
        if (init?.method === "POST") throw new Error("connection lost")
        return response
      })
      expect(await claimImageReward(site, context)).toBe("success")
      expect(
        fetcher.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1)
    })
    it("does not trust a successful POST without a checked readback", async () => {
      const { context, fetcher } = fixture(site)
      const original = fetcher.getMockImplementation()!
      fetcher.mockImplementation(async (url, init) =>
        init?.method === "POST"
          ? Response.json({ success: true })
          : original(url, init),
      )
      expect(await claimImageReward(site, context)).toBe("uncertain")
      expect(
        fetcher.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1)
    })
    it("rejects expired login and does not create a credential", async () => {
      const { context, fetcher } = fixture(site)
      fetcher.mockResolvedValue(
        Response.json({ error: "expired" }, { status: 401 }),
      )
      await expect(claimImageReward(site, context)).rejects.toThrow(
        "authentication_required",
      )
      expect(fetcher).toHaveBeenCalledTimes(1)
    })
    it("does not submit after cancellation", async () => {
      const { context, fetcher } = fixture(site)
      await expect(
        claimImageReward(site, { ...context, signal: AbortSignal.abort() }),
      ).rejects.toThrow()
      expect(
        fetcher.mock.calls.every(([, init]) => init?.method === "GET"),
      ).toBe(true)
    })
  })
}
it("rejects admin FlowRealm sessions", async () => {
  const { context, identity, fetcher } = fixture("flowrealm")
  identity.auth_type = "admin"
  await expect(claimImageReward("flowrealm", context)).rejects.toThrow(
    "authentication_required",
  )
  expect(fetcher).toHaveBeenCalledTimes(1)
})
it("does not submit when reward is disabled", async () => {
  const { context, identity, fetcher } = fixture("songbey")
  identity.checkin!.enabled = false
  expect(await claimImageReward("songbey", context)).toBe("unavailable")
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it("requires the target browser session for Image Playground", async () => {
  const { context, fetcher } = fixture("imagePlayground")
  await expect(
    inspectImageReward("imagePlayground", {
      ...context,
      imagePlaygroundSession: undefined,
    }),
  ).rejects.toThrow("authentication_required")
  expect(fetcher).not.toHaveBeenCalled()
})
