import { beforeEach, describe, expect, it, vi } from "vitest"

import { BROWSER_LOGIN_STATUS } from "~/constants/browserLogin"
import { SITE_TYPES } from "~/constants/siteType"
import { loginAccount } from "~/services/accountLogin"
import { recoverCheckinBrowserLogin } from "~/services/checkin/autoCheckin/providers/checkinBrowserLoginRecovery"

vi.mock("~/services/accountLogin", () => ({ loginAccount: vi.fn() }))

describe("check-in browser login recovery", () => {
  beforeEach(() => vi.resetAllMocks())

  it.each([
    ["huan", "17004", "https://ai.huan666.de", SITE_TYPES.NEW_API],
    ["loxo", "534", "https://loxo.cc", SITE_TYPES.SUB2API],
  ] as const)(
    "restores %s only through the saved LinuxDO login and verifies its identity",
    async (purpose, expectedUserId, siteUrl, siteType) => {
      vi.mocked(loginAccount).mockResolvedValue({
        status: BROWSER_LOGIN_STATUS.Authenticated,
        identity: expectedUserId,
      })

      await expect(
        recoverCheckinBrowserLogin({ purpose, expectedUserId }),
      ).resolves.toBe(true)
      expect(loginAccount).toHaveBeenCalledExactlyOnceWith({
        account: {
          site_url: siteUrl,
          site_type: siteType,
          account_info: { id: expectedUserId },
        },
        methodId: "linuxdo",
        requestId: expect.stringMatching(
          new RegExp(`^${purpose}-checkin-browser-login-`),
        ),
        attended: true,
        useTrustedBrowserSupport: true,
      })
    },
  )

  it.each([
    BROWSER_LOGIN_STATUS.InteractionRequired,
    BROWSER_LOGIN_STATUS.Failed,
    BROWSER_LOGIN_STATUS.Cancelled,
    BROWSER_LOGIN_STATUS.Uncertain,
    BROWSER_LOGIN_STATUS.SessionBusy,
    BROWSER_LOGIN_STATUS.Unsupported,
  ])("does not claim recovery for %s", async (status) => {
    vi.mocked(loginAccount).mockResolvedValue({ status })
    await expect(
      recoverCheckinBrowserLogin({ purpose: "loxo", expectedUserId: "534" }),
    ).resolves.toBe(false)
  })

  it.each([
    { status: BROWSER_LOGIN_STATUS.Authenticated, identity: "999" },
    { status: BROWSER_LOGIN_STATUS.IdentityMismatch },
  ])("does not treat another identity as the saved account", async (result) => {
    vi.mocked(loginAccount).mockResolvedValue(result)
    await expect(
      recoverCheckinBrowserLogin({ purpose: "huan", expectedUserId: "17004" }),
    ).resolves.toBe(false)
  })

  it("requires a saved account id", async () => {
    await expect(
      recoverCheckinBrowserLogin({ purpose: "huan", expectedUserId: "" }),
    ).resolves.toBe(false)
    expect(loginAccount).not.toHaveBeenCalled()
  })

  it("contains thrown native login failures", async () => {
    vi.mocked(loginAccount).mockRejectedValue(new Error("browser unavailable"))
    await expect(
      recoverCheckinBrowserLogin({ purpose: "huan", expectedUserId: "17004" }),
    ).resolves.toBe(false)
  })
})
