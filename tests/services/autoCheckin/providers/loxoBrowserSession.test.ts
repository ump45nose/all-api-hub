import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AUTO_CHECKIN_METHOD_IDS } from "~/constants/checkIn"
import { SITE_TYPES } from "~/constants/siteType"
import { readAccountBrowserIdentityFromTab } from "~/services/accountBrowserSession/identityReader"
import {
  fetchLoxoCheckInStatus,
  performLoxoCheckIn,
} from "~/services/apiService/sub2api/checkin/loxoCheckIn"
import { autoCheckinMethodRegistry } from "~/services/checkin/autoCheckin/providers"
import { recoverCheckinBrowserLogin } from "~/services/checkin/autoCheckin/providers/checkinBrowserLoginRecovery"
import type { AutoCheckinProviderContext } from "~/services/checkin/autoCheckin/providers/contracts"
import { loxoProvider } from "~/services/checkin/autoCheckin/providers/loxo"
import * as newApiBrowserSession from "~/services/checkin/autoCheckin/providers/newApiBrowserSession"
import { clickTurnstileWithBrowserRelay } from "~/services/protectionBypass/browserRelayTurnstile"
import { PROTECTION_BYPASS_USER_COMMANDS } from "~/services/protectionBypass/contracts"
import { CHECKIN_RESULT_STATUS } from "~/types/autoCheckin"
import { TEMP_WINDOW_REQUEST_SOURCES } from "~/types/tempWindowFetch"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { getAllTabs } from "~/utils/browser/tabs"
import { getAllWindows } from "~/utils/browser/windows"
import { userCommandExecution } from "~~/tests/services/protectionBypass/fixtures"
import { buildSiteAccount } from "~~/tests/test-utils/factories"

vi.mock(
  import("~/services/apiService/sub2api/checkin/loxoCheckIn"),
  async (original) => ({
    ...(await original()),
    fetchLoxoCheckInStatus: vi.fn(),
    performLoxoCheckIn: vi.fn(),
  }),
)
vi.mock("~/services/accountBrowserSession/identityReader", () => ({
  readAccountBrowserIdentityFromTab: vi.fn(),
}))
vi.mock(
  "~/services/checkin/autoCheckin/providers/checkinBrowserLoginRecovery",
  () => ({ recoverCheckinBrowserLogin: vi.fn() }),
)
vi.mock("~/services/protectionBypass/browserRelayTurnstile", () => ({
  clickTurnstileWithBrowserRelay: vi.fn(),
  isBrowserRelayAvailable: async () => true,
}))
vi.mock("~/utils/browser/runtimeMessages", async (original) => ({
  ...(await original()),
  sendTabMessageWithRetry: vi.fn(),
}))
vi.mock("~/utils/browser/tabs", async (original) => ({
  ...(await original()),
  focusTab: vi.fn().mockResolvedValue(undefined),
  getAllTabs: vi.fn(),
  updateTab: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("~/utils/browser/windows", async (original) => ({
  ...(await original()),
  getAllWindows: vi.fn(),
}))

const account = buildSiteAccount({
  id: "loxo-account",
  account_info: {
    id: "534",
    username: "tester",
    access_token: "example-access-token",
    quota: 1,
    today_prompt_tokens: 1,
    today_completion_tokens: 1,
    today_quota_consumption: 1,
    today_requests_count: 1,
    today_income: 1,
  },
  site_url: "https://loxo.cc",
  site_type: SITE_TYPES.SUB2API,
})
const context = {
  tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Background,
  protectionBypassExecution: userCommandExecution(
    PROTECTION_BYPASS_USER_COMMANDS.ManualCheckin,
  ),
}
const notChecked = {
  todayReward: undefined,
  enabled: true,
  checkedInToday: false,
  requiresManualVerification: true,
}
const checked = {
  ...notChecked,
  checkedInToday: true,
  todayReward: 0.0384,
}
const pageTab = {
  id: 41,
  windowId: 7,
  index: 0,
  highlighted: false,
  pinned: false,
  url: "https://loxo.cc/check-in",
  active: false,
  incognito: false,
}
let release: ReturnType<typeof vi.fn>
let prepared: ReturnType<typeof vi.spyOn>

const statusProof = {
  outcome: "known",
  availability: "enabled",
  today: "not_checked",
  evidence: { source: "probe", observedAt: 100 },
  requiresManualVerification: true,
}
const checkContext = (): AutoCheckinProviderContext => ({
  ...context,
  statusProof: statusProof as NonNullable<
    AutoCheckinProviderContext["statusProof"]
  >,
})

describe("lOXO check-in", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    release = vi.fn().mockResolvedValue(undefined)
    prepared = vi
      .spyOn(newApiBrowserSession, "prepareNewApiBrowserPage")
      .mockResolvedValue({ release } as never)
    vi.mocked(getAllWindows).mockResolvedValue([])
    vi.mocked(fetchLoxoCheckInStatus).mockResolvedValue(notChecked)
    vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue("534")
    vi.mocked(getAllTabs).mockResolvedValue([pageTab as never])
    vi.mocked(clickTurnstileWithBrowserRelay).mockResolvedValue("clicked")
  })
  afterEach(() => prepared.mockRestore())

  it("allows passive discovery on mirrors without running the personal login there", async () => {
    const candidates = (origin: string) =>
      autoCheckinMethodRegistry
        .getCandidates(SITE_TYPES.SUB2API, origin)
        .map(({ id }) => id)
    expect(candidates("https://loxo.cc")).toContain(
      AUTO_CHECKIN_METHOD_IDS.LoxoDailyCheckIn,
    )
    expect(candidates("https://other.example")).toContain(
      AUTO_CHECKIN_METHOD_IDS.LoxoDailyCheckIn,
    )
    vi.mocked(fetchLoxoCheckInStatus).mockRejectedValueOnce(
      new (await import("~/services/apiTransport/errors")).ApiError(
        "unauthorized",
        401,
      ),
    )
    await expect(
      loxoProvider.getStatus?.({
        account: { ...account, site_url: "https://other.example" },
        observedAt: 100,
        forCheckInExecution: true,
      }),
    ).rejects.toThrow("unauthorized")
    expect(recoverCheckinBrowserLogin).not.toHaveBeenCalled()
  })

  it("exposes captcha requirement from status without treating it as failure", async () => {
    const status = await loxoProvider.getStatus?.({ account, observedAt: 100 })
    expect(status).toEqual({
      outcome: "known",
      availability: "enabled",
      today: "not_checked",
      evidence: { source: "probe", observedAt: 100 },
      requiresManualVerification: true,
    })
  })

  it("re-syncs a rejected saved token through native browser OAuth only for an actual execution", async () => {
    const { ApiError } = await import("~/services/apiTransport/errors")
    vi.mocked(fetchLoxoCheckInStatus)
      .mockRejectedValueOnce(new ApiError("unauthorized", 401))
      .mockRejectedValueOnce(new ApiError("unauthorized", 401))
      .mockResolvedValueOnce(notChecked)
    vi.mocked(recoverCheckinBrowserLogin).mockResolvedValue(true)

    // Passive probes are read-only and never launch a browser login.
    await expect(
      loxoProvider.getStatus?.({ account, observedAt: 100 }),
    ).rejects.toThrow("unauthorized")
    expect(recoverCheckinBrowserLogin).not.toHaveBeenCalled()

    await expect(
      loxoProvider.getStatus?.({
        account,
        observedAt: 100,
        forCheckInExecution: true,
      } as never),
    ).resolves.toMatchObject({
      outcome: "known",
      availability: "enabled",
      today: "not_checked",
      requiresManualVerification: true,
    })
    expect(recoverCheckinBrowserLogin).toHaveBeenCalledExactlyOnceWith({
      purpose: "loxo",
      expectedUserId: "534",
    })
    expect(fetchLoxoCheckInStatus).toHaveBeenCalledTimes(3)
    expect(vi.mocked(fetchLoxoCheckInStatus).mock.calls[2]?.[1]).toEqual({
      allowAuthenticationRecovery: true,
    })
  })

  it("does not launch browser login for transient status failures or failed recovery", async () => {
    const { ApiError } = await import("~/services/apiTransport/errors")
    vi.mocked(fetchLoxoCheckInStatus).mockRejectedValue(
      new ApiError("server unavailable", 503),
    )
    await expect(
      loxoProvider.getStatus?.({
        account,
        observedAt: 100,
        forCheckInExecution: true,
      } as never),
    ).rejects.toThrow()
    expect(recoverCheckinBrowserLogin).not.toHaveBeenCalled()

    vi.mocked(fetchLoxoCheckInStatus).mockRejectedValue(
      new ApiError("unauthorized", 401),
    )
    vi.mocked(recoverCheckinBrowserLogin).mockResolvedValue(false)
    await expect(
      loxoProvider.getStatus?.({
        account,
        observedAt: 100,
        forCheckInExecution: true,
      } as never),
    ).rejects.toThrow()
    expect(recoverCheckinBrowserLogin).toHaveBeenCalledOnce()
  })

  it("opens the regular-profile page and records unconfirmed when no official token is issued", async () => {
    vi.mocked(sendTabMessageWithRetry).mockResolvedValue({
      success: true,
      status: "timeout",
      token: null,
    })
    const result = await loxoProvider.checkIn(account, checkContext())
    expect(result).toMatchObject({
      status: CHECKIN_RESULT_STATUS.UNCERTAIN,
      reasonCode: "checkin_unconfirmed",
    })
    expect(prepared).toHaveBeenCalledWith("https://loxo.cc/check-in", {
      forceNew: true,
    })
    expect(sendTabMessageWithRetry).toHaveBeenCalledTimes(1)
    expect(sendTabMessageWithRetry).toHaveBeenCalledWith(
      41,
      expect.objectContaining({
        action: "waitForTurnstileToken",
        expectWidgetMs: 10_000,
        preTrigger: { kind: "none" },
      }),
      { maxAttempts: 1, frameId: 0 },
    )
    expect(clickTurnstileWithBrowserRelay).toHaveBeenCalledWith(
      expect.objectContaining({ pageUrl: "https://loxo.cc/check-in" }),
    )
    expect(performLoxoCheckIn).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
  })

  it("clicks the native button only after a real official token and confirms by server readback", async () => {
    vi.mocked(sendTabMessageWithRetry)
      .mockResolvedValueOnce({
        success: true,
        status: "token_obtained",
        token: "official-page-token",
      })
      .mockResolvedValueOnce({
        success: true,
        clicked: true,
        reason: "clicked",
      })
    vi.mocked(fetchLoxoCheckInStatus).mockReset().mockResolvedValue(checked)
    const result = await loxoProvider.checkIn(account, checkContext())
    expect(result).toMatchObject({
      status: CHECKIN_RESULT_STATUS.SUCCESS,
      awards: [expect.objectContaining({ id: "today_reward" })],
    })
    expect(clickTurnstileWithBrowserRelay).toHaveBeenCalledOnce()
    expect(sendTabMessageWithRetry).toHaveBeenCalledWith(
      41,
      expect.objectContaining({
        action: "triggerCheckinPageAction",
        trigger: expect.objectContaining({
          kind: "clickSelector",
          selector: '[data-testid="check-in-button"]',
        }),
      }),
      { maxAttempts: 1, frameId: 0 },
    )
    expect(performLoxoCheckIn).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
  })

  it("recovers an explicitly redirected lOXO login page once with native LinuxDO OAuth, then claims", async () => {
    const loginTab = { ...pageTab, id: 42, url: "https://loxo.cc/login" }
    vi.mocked(getAllTabs)
      .mockResolvedValueOnce([loginTab] as never)
      .mockResolvedValue([pageTab] as never)
    vi.mocked(recoverCheckinBrowserLogin).mockResolvedValue(true)
    vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue("534")
    vi.mocked(sendTabMessageWithRetry)
      .mockResolvedValueOnce({
        success: true,
        status: "token_obtained",
        token: "official-page-token",
      })
      .mockResolvedValueOnce({ success: true, clicked: true })
    vi.mocked(fetchLoxoCheckInStatus)
      .mockRejectedValueOnce(new Error("incomplete readback"))
      .mockResolvedValueOnce({
        enabled: true,
        checkedInToday: true,
        requiresManualVerification: true,
        todayReward: 0.0384,
      })

    await expect(
      loxoProvider.checkIn(account, checkContext()),
    ).resolves.toMatchObject({
      status: CHECKIN_RESULT_STATUS.SUCCESS,
    })
    expect(recoverCheckinBrowserLogin).toHaveBeenCalledExactlyOnceWith({
      purpose: "loxo",
      expectedUserId: "534",
    })
    expect(prepared).toHaveBeenCalledTimes(2)
    expect(clickTurnstileWithBrowserRelay).toHaveBeenCalledOnce()
    expect(sendTabMessageWithRetry).toHaveBeenCalledTimes(2)
  })

  it("recovers when a freshly opened check-in page closes or normalizes before open-tab inspection", async () => {
    vi.mocked(getAllTabs)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValue([pageTab] as never)
    vi.mocked(recoverCheckinBrowserLogin).mockResolvedValue(true)
    vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue("534")
    vi.mocked(sendTabMessageWithRetry)
      .mockResolvedValueOnce({
        success: true,
        status: "token_obtained",
        token: "official",
      })
      .mockResolvedValueOnce({ success: true, clicked: true })
    vi.mocked(fetchLoxoCheckInStatus)
      .mockRejectedValueOnce(new Error("incomplete readback"))
      .mockResolvedValueOnce({
        enabled: true,
        checkedInToday: true,
        requiresManualVerification: true,
        todayReward: 0.0384,
      })
    await expect(
      loxoProvider.checkIn(account, checkContext()),
    ).resolves.toMatchObject({ status: CHECKIN_RESULT_STATUS.SUCCESS })
    expect(recoverCheckinBrowserLogin).toHaveBeenCalledExactlyOnceWith({
      purpose: "loxo",
      expectedUserId: "534",
    })
    expect(prepared).toHaveBeenCalledTimes(2)
  })

  it("does not try OAuth while the same account is merely missing from a stale page", async () => {
    vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue(null)
    const result = await loxoProvider.checkIn(account, checkContext())
    expect(result).toMatchObject({
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: "authentication_required",
      messageKey: "autoCheckin:providerFallback.nativePageIdentityMissing",
    })
    expect(recoverCheckinBrowserLogin).not.toHaveBeenCalled()
    expect(clickTurnstileWithBrowserRelay).not.toHaveBeenCalled()
    expect(sendTabMessageWithRetry).not.toHaveBeenCalled()
  })

  it("stops without claiming if official lOXO OAuth recovery does not match the saved account", async () => {
    const loginTab = { ...pageTab, id: 42, url: "https://loxo.cc/login" }
    vi.mocked(getAllTabs).mockResolvedValueOnce([loginTab] as never)
    vi.mocked(recoverCheckinBrowserLogin).mockResolvedValue(false)
    vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue(null)
    await expect(
      loxoProvider.checkIn(account, checkContext()),
    ).resolves.toMatchObject({
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: "authentication_required",
    })
    expect(recoverCheckinBrowserLogin).toHaveBeenCalledOnce()
    expect(clickTurnstileWithBrowserRelay).not.toHaveBeenCalled()
    expect(sendTabMessageWithRetry).not.toHaveBeenCalled()
  })

  it.each([
    ["missing identity", null],
    ["different user", "999"],
  ])("does not touch the widget for %s", async (_label, identity) => {
    vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue(identity)
    await expect(
      loxoProvider.checkIn(account, checkContext()),
    ).resolves.toMatchObject({
      status: "failed",
      reasonCode: "authentication_required",
    })
    expect(clickTurnstileWithBrowserRelay).not.toHaveBeenCalled()
    expect(sendTabMessageWithRetry).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
  })

  it("never replays the claim when the native button cannot be triggered", async () => {
    vi.mocked(sendTabMessageWithRetry)
      .mockResolvedValueOnce({
        success: true,
        status: "token_obtained",
        token: "official-page-token",
      })
      .mockResolvedValueOnce({
        success: true,
        clicked: false,
        reason: "target_not_found",
      })
    await expect(
      loxoProvider.checkIn(account, checkContext()),
    ).resolves.toMatchObject({
      status: "uncertain",
      reasonCode: "checkin_unconfirmed",
    })
    expect(sendTabMessageWithRetry).toHaveBeenCalledTimes(2)
    expect(performLoxoCheckIn).not.toHaveBeenCalled()
  })

  it("treats a newly redirected check-in page as signed out and runs native OAuth recovery instead of upstream_error", async () => {
    vi.mocked(prepared).mockRejectedValueOnce(
      new newApiBrowserSession.CheckInPageRedirectError(true),
    )
    vi.mocked(prepared).mockResolvedValue({ release } as never)
    // Cleanup already closed the redirected tab before recovery begins.
    vi.mocked(getAllTabs).mockResolvedValue([pageTab] as never)
    vi.mocked(recoverCheckinBrowserLogin).mockResolvedValue(true)
    vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue("534")
    vi.mocked(sendTabMessageWithRetry)
      .mockResolvedValueOnce({
        success: true,
        status: "token_obtained",
        token: "official-page-token",
      })
      .mockResolvedValueOnce({ success: true, clicked: true })
    vi.mocked(fetchLoxoCheckInStatus)
      .mockRejectedValueOnce(new Error("incomplete readback"))
      .mockResolvedValueOnce(checked)

    await expect(
      loxoProvider.checkIn(account, checkContext()),
    ).resolves.toMatchObject({
      status: CHECKIN_RESULT_STATUS.SUCCESS,
    })
    expect(prepared).toHaveBeenCalledTimes(2)
    expect(prepared).toHaveBeenNthCalledWith(1, "https://loxo.cc/check-in", {
      forceNew: true,
    })
    expect(recoverCheckinBrowserLogin).toHaveBeenCalledExactlyOnceWith({
      purpose: "loxo",
      expectedUserId: "534",
    })
    expect(clickTurnstileWithBrowserRelay).toHaveBeenCalledOnce()
    expect(sendTabMessageWithRetry).toHaveBeenCalledTimes(2)
  })

  it("checks every same-origin lOXO page and only uses the one proving this account", async () => {
    const stale = { ...pageTab, id: 40, url: "https://loxo.cc/check-in" }
    const live = { ...pageTab, id: 41, url: "https://loxo.cc/check-in" }
    const other = { ...pageTab, id: 42, url: "https://loxo.cc/account" }
    vi.mocked(getAllTabs).mockResolvedValue([
      stale,
      live,
      other,
    ] as unknown as browser.tabs.Tab[])
    vi.mocked(readAccountBrowserIdentityFromTab).mockImplementation(
      async ({ tabId }) => (tabId === stale.id ? null : "534"),
    )
    vi.mocked(sendTabMessageWithRetry)
      .mockResolvedValueOnce({
        success: true,
        status: "token_obtained",
        token: "official-page-token",
      })
      .mockResolvedValueOnce({ success: true, clicked: true })
    vi.mocked(fetchLoxoCheckInStatus)
      .mockRejectedValueOnce(new Error("incomplete readback"))
      .mockResolvedValueOnce({
        enabled: true,
        checkedInToday: true,
        requiresManualVerification: true,
        todayReward: 0.0384,
      })
    const result = await loxoProvider.checkIn(account, checkContext())
    expect(result).toMatchObject({ status: "success" })
    expect(readAccountBrowserIdentityFromTab).toHaveBeenCalledTimes(2)
    expect(sendTabMessageWithRetry).toHaveBeenCalledTimes(2)
    expect(clickTurnstileWithBrowserRelay).toHaveBeenCalledOnce()
    expect(sendTabMessageWithRetry).toHaveBeenNthCalledWith(
      1,
      live.id,
      expect.objectContaining({ action: "waitForTurnstileToken" }),
      expect.anything(),
    )
    expect(sendTabMessageWithRetry).toHaveBeenNthCalledWith(
      2,
      live.id,
      expect.objectContaining({
        trigger: expect.objectContaining({
          selector: '[data-testid="check-in-button"]',
        }),
      }),
      expect.anything(),
    )
  })

  it("checks every same-origin page and never touches a widget when none proves this account", async () => {
    const tabs = [40, 41].map((id) => ({ ...pageTab, id }))
    vi.mocked(getAllTabs).mockResolvedValue(
      tabs as unknown as browser.tabs.Tab[],
    )
    vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue(null)
    await expect(
      loxoProvider.checkIn(account, checkContext()),
    ).resolves.toMatchObject({
      status: "failed",
      reasonCode: "authentication_required",
      messageKey: "autoCheckin:providerFallback.nativePageIdentityMissing",
    })
    expect(readAccountBrowserIdentityFromTab).toHaveBeenCalledTimes(2)
    expect(clickTurnstileWithBrowserRelay).not.toHaveBeenCalled()
    expect(sendTabMessageWithRetry).not.toHaveBeenCalled()
  })

  it("reports an identity mismatch if only another user can be verified", async () => {
    const tabs = [40, 41].map((id) => ({ ...pageTab, id }))
    vi.mocked(getAllTabs).mockResolvedValue(
      tabs as unknown as browser.tabs.Tab[],
    )
    vi.mocked(readAccountBrowserIdentityFromTab)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("999")
    await expect(
      loxoProvider.checkIn(account, checkContext()),
    ).resolves.toMatchObject({
      status: "failed",
      reasonCode: "authentication_required",
      messageKey: "autoCheckin:providerFallback.nativePageIdentityMismatch",
    })
    expect(readAccountBrowserIdentityFromTab).toHaveBeenCalledTimes(2)
    expect(clickTurnstileWithBrowserRelay).not.toHaveBeenCalled()
    expect(sendTabMessageWithRetry).not.toHaveBeenCalled()
  })
})
