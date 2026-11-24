import { beforeEach, describe, expect, it, vi } from "vitest"

import { AUTO_CHECKIN_METHOD_IDS } from "~/constants/checkIn"
import { SITE_TYPES } from "~/constants/siteType"
import { fetchSub2ApiData } from "~/services/apiService/sub2api/account/dashboardRequest"
import { fetchApi } from "~/services/apiTransport/request"
import { autoCheckinMethodRegistry } from "~/services/checkin/autoCheckin/providers"
import { loxoProvider } from "~/services/checkin/autoCheckin/providers/loxo"
import { PROTECTION_BYPASS_USER_COMMANDS } from "~/services/protectionBypass/contracts"
import { TEMP_WINDOW_REQUEST_SOURCES } from "~/types/tempWindowFetch"
import { userCommandExecution } from "~~/tests/services/protectionBypass/fixtures"
import { buildSiteAccount } from "~~/tests/test-utils/factories"

vi.mock(
  import("~/services/apiService/sub2api/account/dashboardRequest"),
  async (original) => ({
    ...(await original()),
    fetchSub2ApiData: vi.fn(),
  }),
)
vi.mock(import("~/services/apiTransport/request"), async (original) => ({
  ...(await original()),
  fetchApi: vi.fn(),
}))

const account = buildSiteAccount({
  site_url: "https://loxo.cc",
  site_type: SITE_TYPES.SUB2API,
})
const context = {
  tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Background,
  protectionBypassExecution: userCommandExecution(
    PROTECTION_BYPASS_USER_COMMANDS.ManualCheckin,
  ),
}

describe("lOXO check-in", () => {
  beforeEach(() => vi.resetAllMocks())

  it("only registers on the verified lOXO origin", () => {
    const candidates = (origin: string) =>
      autoCheckinMethodRegistry
        .getCandidates(SITE_TYPES.SUB2API, origin)
        .map(({ id }) => id)
    expect(candidates("https://loxo.cc")).toContain(
      AUTO_CHECKIN_METHOD_IDS.LoxoDailyCheckIn,
    )
    expect(candidates("https://other.example")).not.toContain(
      AUTO_CHECKIN_METHOD_IDS.LoxoDailyCheckIn,
    )
  })

  it("reports verification with the official page and never submits the claim", async () => {
    vi.mocked(fetchSub2ApiData).mockResolvedValue({
      enabled: true,
      checked_in_today: false,
      captcha_required: true,
    })
    const status = await loxoProvider.getStatus?.({ account, observedAt: 100 })
    expect(status).toMatchObject({ requiresManualVerification: true })
    expect(
      await loxoProvider.checkIn(account, {
        ...context,
        statusProof: status?.outcome === "known" ? status : undefined,
      }),
    ).toMatchObject({
      reasonCode: "manual_verification_required",
      messageParams: { checkInUrl: "https://loxo.cc/check-in" },
    })
    expect(fetchApi).not.toHaveBeenCalled()
  })

  it("submits once when verification is disabled and confirms via a fresh read", async () => {
    vi.mocked(fetchSub2ApiData)
      .mockResolvedValueOnce({
        enabled: true,
        checked_in_today: false,
        captcha_required: false,
      })
      .mockResolvedValueOnce({
        enabled: true,
        checked_in_today: true,
        captcha_required: false,
      })
    vi.mocked(fetchApi).mockResolvedValue({
      code: 0,
      message: "success",
      data: { today_reward: 0.25 },
    })
    const status = await loxoProvider.getStatus?.({ account, observedAt: 100 })
    expect(
      await loxoProvider.checkIn(account, {
        ...context,
        statusProof: status?.outcome === "known" ? status : undefined,
      }),
    ).toMatchObject({ status: "success" })
    expect(fetchApi).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      endpoint: "/api/v1/user/check-in",
      options: { method: "POST", body: "{}" },
    })
    expect(fetchSub2ApiData).toHaveBeenCalledTimes(2)
  })
})
