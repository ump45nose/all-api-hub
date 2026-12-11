import { beforeEach, describe, expect, it, vi } from "vitest"

import { SITE_TYPES } from "~/constants/siteType"
import { createPersonalBrowserProvider } from "~/services/checkin/autoCheckin/providers/personalBrowser"
import { runOneSite } from "~/services/checkin/personalGroup/runner"
import { PERSONAL_CHECKIN_SITES } from "~/services/checkin/personalGroup/siteActions"

vi.mock("~/services/checkin/personalGroup/runner", () => ({
  runOneSite: vi.fn(),
}))

describe("personal browser check-in provider", () => {
  beforeEach(() => vi.resetAllMocks())

  it("runs a matching account and maps the result", async () => {
    const provider = createPersonalBrowserProvider(PERSONAL_CHECKIN_SITES.Pipi)
    vi.mocked(runOneSite).mockResolvedValue({
      site: "pipi",
      outcome: "success",
    })
    const account = {
      site_type: SITE_TYPES.PIPI,
      site_url: "https://img.pipiwangcom.com",
    } as Parameters<typeof provider.checkIn>[0]
    const context = {} as Parameters<typeof provider.checkIn>[1]

    expect(await provider.checkIn(account, context)).toEqual({
      status: "success",
    })
    expect(runOneSite).toHaveBeenCalledOnce()
  })

  it("rejects an account from another origin without running the action", async () => {
    const provider = createPersonalBrowserProvider(PERSONAL_CHECKIN_SITES.Pipi)
    const account = {
      site_type: SITE_TYPES.PIPI,
      site_url: "https://example.com",
    } as Parameters<typeof provider.checkIn>[0]
    const context = {} as Parameters<typeof provider.checkIn>[1]

    expect((await provider.checkIn(account, context)).status).toBe("failed")
    expect(runOneSite).not.toHaveBeenCalled()
  })
})
