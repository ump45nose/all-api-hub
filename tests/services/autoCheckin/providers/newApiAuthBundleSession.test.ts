import { afterEach, describe, expect, it, vi } from "vitest"

import { SITE_TYPES } from "~/constants/siteType"
import { newApiAuthBundleContentSessionExtractor } from "~/services/accountSiteOnboarding/contentSession/newApiAuthBundle"

const context = { siteTypeHint: SITE_TYPES.NEW_API }
const origin = "https://seekai.cc"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("dashboard refresh used by browser check-in", () => {
  it("shares the page refresh lock and parses a live modern AuthBundle", async () => {
    vi.stubGlobal("location", { origin })
    const locks = {
      request: vi.fn(async (_name, _options, callback) => callback()),
    }
    vi.stubGlobal("navigator", { locks })
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            access_token: "temporary",
            token_type: "Bearer",
            access_expires_at: Date.now() / 1000 + 600,
            session: { sid: "session", current: true },
            user: { id: 123, username: "fixture" },
          },
        }),
      ),
    )
    vi.stubGlobal("fetch", fetchMock)
    const result =
      await newApiAuthBundleContentSessionExtractor.extract(context)
    expect(result).toMatchObject({
      userId: "123",
      transientAuth: { origin, token: "temporary" },
    })
    expect(locks.request).toHaveBeenCalledWith(
      "new-api:auth-refresh",
      expect.objectContaining({
        mode: "exclusive",
      }),
      expect.any(Function),
    )
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledWith(
      `${origin}/api/user/auth/refresh`,
      expect.objectContaining({
        method: "POST",
        credentials: "include",
      }),
    )
  })

  it("still recognizes a legacy server without the refresh endpoint", async () => {
    vi.stubGlobal("location", { origin })
    vi.stubGlobal("navigator", {})
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
    )
    expect(
      await newApiAuthBundleContentSessionExtractor.extract(context),
    ).toBeNull()
  })

  it("holds the refresh lock until a slow response finishes", async () => {
    vi.useFakeTimers()
    vi.stubGlobal("location", { origin })
    let held = false
    vi.stubGlobal("navigator", {
      locks: {
        request: vi.fn(async (_name, _options, callback) => {
          held = true
          try {
            return await callback()
          } finally {
            held = false
          }
        }),
      },
    })
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((resolve) => {
            setTimeout(
              () => resolve(new Response(null, { status: 404 })),
              16_000,
            )
          }),
      ),
    )
    const pending = newApiAuthBundleContentSessionExtractor.extract(context)
    await vi.advanceTimersByTimeAsync(8_000)
    expect(held).toBe(true)
    await vi.advanceTimersByTimeAsync(8_000)
    await expect(pending).resolves.toBeNull()
    expect(held).toBe(false)
  })
})
