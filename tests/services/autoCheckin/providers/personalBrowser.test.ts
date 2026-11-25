import { beforeEach, describe, expect, it, vi } from "vitest"

import { SITE_TYPES } from "~/constants/siteType"
import { createPersonalBrowserProvider } from "~/services/checkin/autoCheckin/providers/personalBrowser"
import { runOneSite } from "~/services/checkin/personalGroup/runner"
import { PERSONAL_CHECKIN_SITES } from "~/services/checkin/personalGroup/siteActions"

vi.mock("~/services/checkin/personalGroup/runner", () => ({
  runOneSite: vi.fn(),
}))

describe("personal browser check-in provider", () => {
  const stored: Record<string, unknown> = {}
  beforeEach(() => {
    vi.resetAllMocks()
    for (const key of Object.keys(stored)) delete stored[key]
    vi.stubGlobal("browser", {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: stored[key] })),
          set: vi.fn(async (value: Record<string, unknown>) => {
            Object.assign(stored, value)
          }),
        },
      },
    })
  })

  it("does not replay a free draw when the browser response is uncertain", async () => {
    const provider = createPersonalBrowserProvider(
      PERSONAL_CHECKIN_SITES.LuckyG,
    )
    vi.mocked(runOneSite).mockResolvedValue({
      site: PERSONAL_CHECKIN_SITES.LuckyG,
      outcome: "uncertain",
    })
    const account = {
      id: "lucky-account",
      site_type: SITE_TYPES.LUCKYG,
      site_url: "https://luckyg.131518.xyz",
    } as Parameters<typeof provider.checkIn>[0]
    const context = {} as Parameters<typeof provider.checkIn>[1]

    const first = await provider.checkIn(account, context)
    const second = await provider.checkIn(account, context)

    expect(first.status).toBe("uncertain")
    expect(second.status).toBe("uncertain")
    expect(runOneSite).toHaveBeenCalledTimes(1)
    expect(stored["personalFreeDrawAttemptV1:lucky-account"]).toMatchObject({
      outcome: "uncertain",
    })
  })

  it("allows retrying luckyg later the same day when a prior check never pressed draw", async () => {
    const provider = createPersonalBrowserProvider(
      PERSONAL_CHECKIN_SITES.LuckyG,
    )
    vi.mocked(runOneSite)
      .mockResolvedValueOnce({
        site: PERSONAL_CHECKIN_SITES.LuckyG,
        outcome: "unavailable",
      })
      .mockResolvedValueOnce({
        site: PERSONAL_CHECKIN_SITES.LuckyG,
        outcome: "already_checked",
      })
    const account = {
      id: "lucky-retry-account",
      site_type: SITE_TYPES.LUCKYG,
      site_url: "https://luckyg.131518.xyz",
    } as Parameters<typeof provider.checkIn>[0]
    const context = {} as Parameters<typeof provider.checkIn>[1]

    const first = await provider.checkIn(account, context)
    const second = await provider.checkIn(account, context)

    expect(first.status).toBe("skipped")
    expect(second.status).toBe("already_checked")
    expect(runOneSite).toHaveBeenCalledTimes(2)
  })

  it("matches SudoBug accounts on both sudobug.top and migrated lizhiapi.top origins", () => {
    const provider = createPersonalBrowserProvider(
      PERSONAL_CHECKIN_SITES.SudoBug,
    )
    for (const siteUrl of ["https://sudobug.top", "https://lizhiapi.top"]) {
      expect(
        provider.getReadiness({
          id: "sudobug-acc",
          site_type: SITE_TYPES.NEW_API,
          site_url: siteUrl,
          account_info: { id: "42" },
        } as any),
      ).toEqual({ ready: true })
    }
  })
})
