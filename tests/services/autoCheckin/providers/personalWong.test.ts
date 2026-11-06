import { beforeEach, describe, expect, it, vi } from "vitest"

import { SITE_TYPES } from "~/constants/siteType"
import { personalWongGongyiProvider } from "~/services/checkin/autoCheckin/providers/personalWong"
import { runOneSite } from "~/services/checkin/personalGroup/runner"
import { PROTECTION_BYPASS_USER_COMMANDS } from "~/services/protectionBypass/contracts"
import { AuthTypeEnum, SiteHealthStatus, type SiteAccount } from "~/types"
import { TEMP_WINDOW_REQUEST_SOURCES } from "~/types/tempWindowFetch"
import { getAllTabs } from "~/utils/browser/tabs"
import { userCommandExecution } from "~~/tests/services/protectionBypass/fixtures"
import { buildCheckInConfig } from "~~/tests/test-utils/checkIn"

vi.mock("~/services/apiService/newApiFamily/request", () => ({
  newApiFamilyRequests: {
    envelope: vi.fn(),
  },
}))
vi.mock("~/services/checkin/personalGroup/runner", () => ({
  runOneSite: vi.fn(),
}))
vi.mock("~/utils/browser/tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/utils/browser/tabs")>()),
  getAllTabs: vi.fn(),
}))

const mockAccount: SiteAccount = {
  id: "test-id",
  site_name: "WONG公益站",
  site_url: "https://wong.example.com",
  site_type: SITE_TYPES.WONG_GONGYI,
  authType: AuthTypeEnum.AccessToken,
  exchange_rate: 7.0,
  notes: "",
  tagIds: [],
  disabled: false,
  excludeFromTotalBalance: false,
  excludeFromTodayIncome: false,
  checkIn: buildCheckInConfig({ automaticExecutionEnabled: true }),
  health: { status: SiteHealthStatus.Healthy },
  account_info: {
    id: "123",
    access_token: "token",
    username: "test",
    quota: 1000,
    today_prompt_tokens: 0,
    today_completion_tokens: 0,
    today_quota_consumption: 0,
    today_requests_count: 0,
    today_income: 0,
  },
  last_sync_time: Date.now(),
  created_at: Date.now(),
  updated_at: Date.now(),
  user_updated_at: Date.now(),
}
const personalAccount = { ...mockAccount, site_url: "https://wzw.pp.ua" }

const DEFAULT_PROVIDER_CONTEXT = {
  tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Background,
  protectionBypassExecution: userCommandExecution(
    PROTECTION_BYPASS_USER_COMMANDS.ManualCheckin,
  ),
} as const

const envelope = async () =>
  vi.mocked(
    (await import("~/services/apiService/newApiFamily/request"))
      .newApiFamilyRequests.envelope,
  )

describe("personalWongGongyiProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("uses the verified signed-in page for WONG without sending an API POST", async () => {
    vi.mocked(getAllTabs).mockResolvedValue([
      { url: "https://wzw.pp.ua/console/topup", id: 1 },
    ] as never)
    vi.mocked(runOneSite).mockResolvedValue({
      site: "wong",
      outcome: "already_checked",
    })
    expect(
      await personalWongGongyiProvider.checkIn(
        personalAccount,
        DEFAULT_PROVIDER_CONTEXT,
      ),
    ).toEqual({ status: "already_checked" })
    expect(runOneSite).toHaveBeenCalledWith(
      "wong",
      DEFAULT_PROVIDER_CONTEXT.protectionBypassExecution,
      DEFAULT_PROVIDER_CONTEXT.tempWindowRequestSource,
      "123",
    )
    expect(await envelope()).not.toHaveBeenCalled()
  })

  it("keeps the saved-credential POST without a signed-in page or on other deployments", async () => {
    const mockedEnvelope = await envelope()
    mockedEnvelope.mockResolvedValue({
      success: true,
      message: "",
      data: { enabled: true, checked_in: false },
    })
    vi.mocked(getAllTabs).mockResolvedValueOnce([
      { url: "https://wzw.pp.ua/console/personal", id: 1 },
    ] as never)
    await expect(
      personalWongGongyiProvider.checkIn(
        personalAccount,
        DEFAULT_PROVIDER_CONTEXT,
      ),
    ).resolves.toMatchObject({ status: "success" })
    vi.mocked(getAllTabs).mockRejectedValueOnce(new Error("tabs unavailable"))
    await expect(
      personalWongGongyiProvider.checkIn(
        personalAccount,
        DEFAULT_PROVIDER_CONTEXT,
      ),
    ).resolves.toMatchObject({ status: "success" })
    await expect(
      personalWongGongyiProvider.checkIn(mockAccount, DEFAULT_PROVIDER_CONTEXT),
    ).resolves.toMatchObject({ status: "success" })

    expect(getAllTabs).toHaveBeenCalledTimes(2)
    expect(runOneSite).not.toHaveBeenCalled()
    expect(mockedEnvelope).toHaveBeenCalledTimes(3)
    expect(mockedEnvelope.mock.calls[0]?.[1]).toMatchObject({
      options: { method: "POST" },
    })
  })

  it("allows the canonical WONG browser session without an access token", () => {
    expect(
      personalWongGongyiProvider.getReadiness({
        ...personalAccount,
        account_info: { ...mockAccount.account_info, access_token: "" },
      }),
    ).toEqual({ ready: true })
    expect(
      personalWongGongyiProvider.getReadiness({
        ...mockAccount,
        account_info: { ...mockAccount.account_info, access_token: "" },
      }),
    ).toEqual({ ready: false, reason: "credentials_missing" })
    expect(
      personalWongGongyiProvider.getReadiness({
        ...personalAccount,
        account_info: { ...mockAccount.account_info, id: "" },
      }),
    ).toEqual({ ready: false, reason: "account_data_missing" })
  })

  it("recognizes WONG's already-checked message when GET omits status data", async () => {
    const mockedEnvelope = await envelope()
    mockedEnvelope.mockResolvedValueOnce({
      success: false,
      message: "今天已经签到过啦",
      data: undefined,
    })

    await expect(
      personalWongGongyiProvider.detect!({
        account: mockAccount,
        observedAt: 223,
      }),
    ).resolves.toMatchObject({
      detection: { outcome: "matched" },
      status: { availability: "enabled", today: "checked" },
    })
    expect(mockedEnvelope).toHaveBeenCalledTimes(1)
    expect(mockedEnvelope.mock.calls[0]?.[1]).toMatchObject({
      endpoint: "/api/user/checkin",
      options: { method: "GET" },
    })
  })

  it("keeps the strict readback results for complete status envelopes", async () => {
    const mockedEnvelope = await envelope()
    mockedEnvelope
      .mockResolvedValueOnce({
        success: true,
        message: "",
        data: { enabled: false, checked_in: false },
      })
      .mockResolvedValueOnce({ success: true, message: "", data: {} })
      .mockResolvedValueOnce({
        success: false,
        message: "backend rejected the request",
        data: { enabled: true, checked_in: false },
      })

    await expect(
      personalWongGongyiProvider.getStatus!({
        account: mockAccount,
        observedAt: 220,
      }),
    ).resolves.toMatchObject({ availability: "disabled", today: "not_checked" })
    await expect(
      personalWongGongyiProvider.getStatus!({
        account: mockAccount,
        observedAt: 221,
      }),
    ).resolves.toBeUndefined()
    await expect(
      personalWongGongyiProvider.getStatus!({
        account: mockAccount,
        observedAt: 222,
      }),
    ).resolves.toBeUndefined()
  })
})
