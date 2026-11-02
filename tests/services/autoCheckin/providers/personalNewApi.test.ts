import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { SITE_TYPES } from "~/constants/siteType"
import { readAccountBrowserIdentityFromTab } from "~/services/accountBrowserSession/identityReader"
import {
  resolveAccountSiteRouteUrl,
  SITE_ROUTE_KINDS,
} from "~/services/accounts/utils/siteRouteResolver"
import { newApiFamilyRequests } from "~/services/apiService/newApiFamily/request"
import { API_ERROR_CODES, ApiError } from "~/services/apiTransport/errors"
import { createCompatibilityCheckInConfig } from "~/services/checkin/autoCheckin/configuration/compatibilityConfig"
import { executeSelectedCheckIn } from "~/services/checkin/autoCheckin/methods"
import { autoCheckinMethodRegistry } from "~/services/checkin/autoCheckin/providers"
import { newApiProvider as registeredNewApiProvider } from "~/services/checkin/autoCheckin/providers/newApi"
import { newApiProvider } from "~/services/checkin/autoCheckin/providers/personalNewApi"
import { clickTurnstileWithBrowserRelay } from "~/services/protectionBypass/browserRelayTurnstile"
import { PROTECTION_BYPASS_USER_COMMANDS } from "~/services/protectionBypass/contracts"
import { AuthTypeEnum, SiteHealthStatus } from "~/types"
import { CHECKIN_RESULT_STATUS } from "~/types/autoCheckin"
import { TEMP_WINDOW_REQUEST_SOURCES } from "~/types/tempWindowFetch"
import { isAllowedIncognitoAccess } from "~/utils/browser/runtime"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import {
  createTab,
  focusTab,
  getAllTabs,
  getTab,
  removeTab,
  updateTab,
} from "~/utils/browser/tabs"
import {
  tempWindowTriggerCheckinPageAction,
  tempWindowTurnstileFetch,
} from "~/utils/browser/tempWindowFetch"
import { getAllWindows, updateWindow } from "~/utils/browser/windows"
import { safeRandomUUID } from "~/utils/core/identifier"
import { userCommandExecution } from "~~/tests/services/protectionBypass/fixtures"
import { createAutoCheckinMutationLifecycle } from "~~/tests/test-utils/autoCheckin"
import { buildCheckInConfig } from "~~/tests/test-utils/checkIn"
import { buildSiteAccount } from "~~/tests/test-utils/factories"

const { mockFetchSupportCheckIn } = vi.hoisted(() => ({
  mockFetchSupportCheckIn: vi.fn(),
}))

vi.mock("~/services/apiService/newApiFamily/request", () => ({
  newApiFamilyRequests: {
    data: vi.fn(),
    envelope: vi.fn(),
  },
}))

vi.mock(
  "~/services/apiService/newApiFamily/default/accountBootstrap",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("~/services/apiService/newApiFamily/default/accountBootstrap")
      >()
    return { ...actual, fetchSupportCheckIn: mockFetchSupportCheckIn }
  },
)

vi.mock("~/utils/browser/tempWindowFetch", () => ({
  tempWindowTriggerCheckinPageAction: vi.fn(),
  tempWindowTurnstileFetch: vi.fn(),
}))

vi.mock("~/utils/browser/tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/utils/browser/tabs")>()),
  createTab: vi.fn(),
  getTab: vi.fn(),
  removeTab: vi.fn(),
  focusTab: vi.fn(),
  getAllTabs: vi.fn(),
  updateTab: vi.fn(),
}))
vi.mock("~/utils/browser/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/utils/browser/runtime")>()),
  isAllowedIncognitoAccess: vi.fn(),
}))
vi.mock("~/utils/browser/windows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/utils/browser/windows")>()),
  getAllWindows: vi.fn(),
  updateWindow: vi.fn(),
}))
vi.mock("~/utils/browser/runtimeMessages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/utils/browser/runtimeMessages")>()),
  sendTabMessageWithRetry: vi.fn(),
}))

vi.mock("~/services/accountBrowserSession/identityReader", () => ({
  readAccountBrowserIdentityFromTab: vi.fn(),
}))

vi.mock("~/services/protectionBypass/browserRelayTurnstile", () => ({
  clickTurnstileWithBrowserRelay: vi.fn(),
}))

vi.mock("~/utils/core/identifier", () => ({
  safeRandomUUID: vi.fn(),
}))

vi.mock("~/services/accounts/utils/siteRouteResolver", () => ({
  SITE_ROUTE_KINDS: {
    CheckIn: "checkIn",
  },
  resolveAccountSiteRouteUrl: vi.fn(() =>
    Promise.resolve("https://site.example.invalid/console/personal"),
  ),
}))

const mockAccount = buildSiteAccount({
  id: "test-id",
  site_name: "Test",
  site_url: "https://site.example.invalid",
  site_type: SITE_TYPES.NEW_API,
  authType: AuthTypeEnum.AccessToken,
  exchange_rate: 7.0,
  notes: "",
  tagIds: [],
  checkIn: buildCheckInConfig({ automaticExecutionEnabled: true }),
  health: { status: SiteHealthStatus.Healthy },
  account_info: {
    id: "123",
    access_token: "test-token",
    username: "test",
    quota: 1000,
    today_prompt_tokens: 0,
    today_completion_tokens: 0,
    today_quota_consumption: 0,
    today_requests_count: 0,
    today_income: 0,
  },
})

const DEFAULT_PROVIDER_CONTEXT = {
  tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Background,
  protectionBypassExecution: userCommandExecution(
    PROTECTION_BYPASS_USER_COMMANDS.ManualCheckin,
  ),
} as const

const checkInForTest = (
  account: Parameters<typeof newApiProvider.checkIn>[0],
  context: Parameters<
    typeof newApiProvider.checkIn
  >[1] = DEFAULT_PROVIDER_CONTEXT,
) => newApiProvider.checkIn(account, context)

const mockCheckInStatusSequence = (...checkedInToday: boolean[]) => {
  const mock = vi.mocked(newApiFamilyRequests.data)
  for (const checked of checkedInToday) {
    mock.mockResolvedValueOnce({
      stats: { checked_in_today: checked },
    } as any)
  }
}

describe("newApiProvider", () => {
  afterEach(() => vi.useRealTimers())
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(clickTurnstileWithBrowserRelay).mockResolvedValue("unavailable")
    vi.mocked(getAllTabs).mockResolvedValue([])
    vi.mocked(getAllWindows).mockResolvedValue([])
    vi.mocked(updateWindow).mockResolvedValue(null)
    mockFetchSupportCheckIn.mockResolvedValue(undefined)
    vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
      "https://site.example.invalid/console/personal",
    )
    vi.mocked(safeRandomUUID).mockImplementation((prefix?: string) =>
      prefix ? `${prefix}-mock-uuid` : "mock-uuid",
    )
  })

  it("keeps passive status refresh from activating tabs or refreshing a dashboard session", async () => {
    const account = { ...mockAccount, site_url: "https://seekai.cc" }
    vi.mocked(getAllTabs).mockResolvedValue([
      { id: 101, url: "https://seekai.cc/profile" } as browser.tabs.Tab,
    ])
    vi.mocked(newApiFamilyRequests.data).mockResolvedValue({
      enabled: true,
      stats: { checked_in_today: false },
    } as any)
    await expect(
      newApiProvider.getStatus!({ account, observedAt: Date.now() }),
    ).resolves.toMatchObject({ today: "not_checked" })
    expect(getAllTabs).not.toHaveBeenCalled()
    expect(focusTab).not.toHaveBeenCalled()
    expect(sendTabMessageWithRetry).not.toHaveBeenCalled()
  })

  it("registers the shared provider for ModelFlare accounts", () => {
    expect(
      autoCheckinMethodRegistry.getCandidates(SITE_TYPES.MODELFLARE),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provider: registeredNewApiProvider }),
      ]),
    )
  })

  describe("getReadiness", () => {
    it("returns ready for a valid account", () => {
      expect(newApiProvider.getReadiness(mockAccount)).toEqual({ ready: true })
    })

    it("leaves automatic-execution intent to the Module", () => {
      const account = {
        ...mockAccount,
        checkIn: buildCheckInConfig(),
      }
      expect(newApiProvider.getReadiness(account)).toEqual({ ready: true })
    })

    it("explains when account data is missing", () => {
      const account = {
        ...mockAccount,
        account_info: { ...mockAccount.account_info, id: "" },
      }
      expect(newApiProvider.getReadiness(account)).toEqual({
        ready: false,
        reason: "account_data_missing",
      })
    })

    it("explains when saved credentials are missing", () => {
      const account = {
        ...mockAccount,
        authType: AuthTypeEnum.AccessToken,
        account_info: { ...mockAccount.account_info, access_token: "" },
      }
      expect(newApiProvider.getReadiness(account)).toEqual({
        ready: false,
        reason: "credentials_missing",
      })
    })

    it("treats missing authType as access-token auth", () => {
      const account = {
        ...mockAccount,
        authType: undefined as any,
      }
      expect(newApiProvider.getReadiness(account)).toEqual({ ready: true })
    })

    it("requires an access token when authType is missing", () => {
      const account = {
        ...mockAccount,
        authType: undefined as any,
        account_info: { ...mockAccount.account_info, access_token: "" },
      }
      expect(newApiProvider.getReadiness(account)).toEqual({
        ready: false,
        reason: "credentials_missing",
      })
    })

    it("allows cookie-auth accounts to check in without an access token", () => {
      const account = {
        ...mockAccount,
        authType: AuthTypeEnum.Cookie,
        account_info: { ...mockAccount.account_info, access_token: "" },
      }
      expect(newApiProvider.getReadiness(account)).toEqual({ ready: true })
    })
  })

  describe("read-only status", () => {
    it.each([
      {
        error: new ApiError(
          "localized denial",
          200,
          "/api/user/checkin",
          API_ERROR_CODES.BUSINESS_ERROR,
          "AUTH_INSUFFICIENT_PRIVILEGE",
        ),
        reason: "permission_denied",
      },
      {
        error: new ApiError(
          "Permission denied. Insufficient privileges.",
          503,
          "/api/user/checkin",
          API_ERROR_CODES.BUSINESS_ERROR,
        ),
        reason: "source_unavailable",
      },
      {
        error: new Error("Permission denied. Insufficient privileges."),
        reason: "invalid_response",
      },
    ])(
      "preserves structured error evidence as $reason",
      async ({ error, reason }) => {
        vi.mocked(newApiFamilyRequests.data).mockRejectedValueOnce(error)
        await expect(
          newApiProvider.detect!({ account: mockAccount, observedAt: 202 }),
        ).resolves.toEqual({
          outcome: "unknown",
          reason,
          attemptedAt: 202,
        })
      },
    )

    it.each([
      "无权进行此操作，权限不足",
      "Permission denied. Insufficient privileges.",
    ])("classifies a message-only permission denial: %s", async (message) => {
      vi.mocked(newApiFamilyRequests.data).mockRejectedValueOnce(
        new ApiError(
          message,
          200,
          "/api/user/checkin",
          API_ERROR_CODES.BUSINESS_ERROR,
        ),
      )
      await expect(
        newApiProvider.detect!({ account: mockAccount, observedAt: 202 }),
      ).resolves.toEqual({
        outcome: "unknown",
        reason: "permission_denied",
        attemptedAt: 202,
      })
      expect(newApiFamilyRequests.envelope).not.toHaveBeenCalled()
    })

    it("uses public site status to classify a disabled deployment independently of error copy", async () => {
      vi.mocked(newApiFamilyRequests.data).mockRejectedValueOnce(
        new ApiError(
          "check-in unavailable",
          undefined,
          "/api/user/checkin",
          API_ERROR_CODES.BUSINESS_ERROR,
        ),
      )
      mockFetchSupportCheckIn.mockResolvedValueOnce(false)

      await expect(
        newApiProvider.detect!({ account: mockAccount, observedAt: 199 }),
      ).resolves.toEqual({
        detection: {
          outcome: "matched",
          evidence: { source: "probe", observedAt: 199 },
        },
        status: {
          outcome: "known",
          availability: "disabled",
          evidence: { source: "probe", observedAt: 199 },
        },
      })
      expect(mockFetchSupportCheckIn).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: mockAccount.site_url,
          auth: expect.objectContaining({
            authType: AuthTypeEnum.AccessToken,
          }),
        }),
        undefined,
      )
    })

    it("does not misclassify other business errors while public status remains enabled", async () => {
      vi.mocked(newApiFamilyRequests.data).mockRejectedValueOnce(
        new ApiError(
          "failed to update quota",
          undefined,
          "/api/user/checkin",
          API_ERROR_CODES.BUSINESS_ERROR,
        ),
      )
      mockFetchSupportCheckIn.mockResolvedValueOnce(true)

      await expect(
        newApiProvider.detect!({ account: mockAccount, observedAt: 200 }),
      ).resolves.toEqual({
        outcome: "unknown",
        reason: "invalid_response",
        attemptedAt: 200,
      })
    })

    it("selects a valid disabled deployment without issuing POST", async () => {
      vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
        enabled: false,
        stats: { checked_in_today: false },
      } as any)

      await expect(
        newApiProvider.detect!({ account: mockAccount, observedAt: 200 }),
      ).resolves.toEqual({
        detection: {
          outcome: "matched",
          evidence: { source: "probe", observedAt: 200 },
        },
        status: {
          outcome: "known",
          availability: "disabled",
          today: "not_checked",
          evidence: { source: "probe", observedAt: 200 },
        },
      })
      expect(newApiFamilyRequests.envelope).not.toHaveBeenCalled()
    })

    it("treats a malformed status envelope as unknown", async () => {
      vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
        enabled: true,
        stats: {},
      } as any)

      await expect(
        newApiProvider.detect!({ account: mockAccount, observedAt: 201 }),
      ).resolves.toEqual({
        outcome: "unknown",
        reason: "invalid_response",
        attemptedAt: 201,
      })
    })

    it("classifies an authenticated status read failure without hiding it", async () => {
      vi.mocked(newApiFamilyRequests.data).mockRejectedValueOnce(
        new ApiError("authentication required", 401),
      )

      await expect(
        newApiProvider.detect!({ account: mockAccount, observedAt: 202 }),
      ).resolves.toEqual({
        outcome: "unknown",
        reason: "authentication_required",
        attemptedAt: 202,
      })
    })
  })

  describe("checkIn", () => {
    it("preserves the popup source through native page check-in and status polling", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "missing check-in signature header",
        data: null,
      })
      vi.mocked(tempWindowTriggerCheckinPageAction).mockResolvedValueOnce({
        success: true,
        reason: "clicked",
        identity: { userId: "123", user: { id: "123" } },
        trigger: {
          status: "clicked",
          clicked: true,
          reason: "clicked",
          detection: {
            hasTurnstile: false,
            reasons: [],
            score: 0,
            title: "Check in",
            url: "https://site.example.invalid/console/personal",
          },
        },
      })
      mockCheckInStatusSequence(false, true)

      const result = await checkInForTest(mockAccount, {
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
        protectionBypassExecution: userCommandExecution(
          PROTECTION_BYPASS_USER_COMMANDS.ManualCheckin,
        ),
      })

      expect(result).toEqual({
        status: "already_checked",
        messageKey: "autoCheckin:providerFallback.alreadyCheckedToday",
        data: expect.objectContaining({
          reason: "clicked",
        }),
      })
      expect(
        vi.mocked(newApiFamilyRequests.envelope).mock.calls[0]?.[0],
      ).toMatchObject({
        accountId: "test-id",
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
        protectionBypassExecution: expect.objectContaining({
          kind: "user_command",
          command: "manual_checkin",
          surface: "options",
        }),
      })
      expect(
        vi.mocked(newApiFamilyRequests.data).mock.calls[0]?.[0],
      ).toMatchObject({
        accountId: "test-id",
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
        protectionBypassExecution: expect.objectContaining({
          kind: "user_command",
          command: "manual_checkin",
          surface: "options",
        }),
      })
      expect(tempWindowTriggerCheckinPageAction).toHaveBeenCalledWith(
        expect.objectContaining({
          originUrl: "https://site.example.invalid",
          pageUrl: "https://site.example.invalid/console/personal",
          siteType: SITE_TYPES.NEW_API,
          expectedUserId: "123",
          accountId: "test-id",
          authType: AuthTypeEnum.AccessToken,
          trigger: { kind: "checkinButton" },
          tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
          protectionBypassExecution: expect.objectContaining({
            kind: "user_command",
            command: "manual_checkin",
            surface: "options",
          }),
        }),
      )
      expect(tempWindowTurnstileFetch).not.toHaveBeenCalled()
    })

    it("uses native page check-in for generic check-in API failures", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "server rejected the check-in request",
        data: null,
      })
      vi.mocked(tempWindowTriggerCheckinPageAction).mockResolvedValueOnce({
        success: true,
        reason: "clicked",
        identity: { userId: "123", user: { id: "123" } },
      })
      mockCheckInStatusSequence(false, true)

      const result = await checkInForTest(mockAccount)

      expect(result.status).toBe("already_checked")
      expect(tempWindowTriggerCheckinPageAction).toHaveBeenCalledTimes(1)
      expect(tempWindowTurnstileFetch).not.toHaveBeenCalled()
    })

    it("does not treat unrelated authority errors as auth blocks for native fallback", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "upstream authority rejected the dynamic signature",
        data: null,
      })
      vi.mocked(tempWindowTriggerCheckinPageAction).mockResolvedValueOnce({
        success: true,
        reason: "clicked",
        identity: { userId: "123", user: { id: "123" } },
      })
      mockCheckInStatusSequence(false, true)

      const result = await checkInForTest(mockAccount)

      expect(result.status).toBe("already_checked")
      expect(tempWindowTriggerCheckinPageAction).toHaveBeenCalledTimes(1)
    })

    it("keeps native page action request ids scoped to each provider attempt", async () => {
      vi.mocked(safeRandomUUID)
        .mockReturnValueOnce("native-checkin-test-id-first")
        .mockReturnValueOnce("native-checkin-test-id-second")
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValue({
        success: false,
        message: "missing check-in signature header",
        data: null,
      })
      vi.mocked(tempWindowTriggerCheckinPageAction).mockResolvedValue({
        success: true,
        reason: "clicked",
        identity: { userId: "123", user: { id: "123" } },
      })
      mockCheckInStatusSequence(false, true, false, true)

      await checkInForTest(mockAccount)
      await checkInForTest(mockAccount)

      const requestIds = vi
        .mocked(tempWindowTriggerCheckinPageAction)
        .mock.calls.map(([params]) => params.requestId)

      expect(safeRandomUUID).toHaveBeenCalledWith("native-checkin-test-id")
      expect(requestIds).toEqual([
        "native-checkin-test-id-first",
        "native-checkin-test-id-second",
      ])
    })

    it("keeps a failed response when public site status reports check-in disabled", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "check-in unavailable",
        data: null,
      })
      mockFetchSupportCheckIn.mockResolvedValueOnce(false)

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "failed",
        reasonCode: "method_disabled",
        messageKey: "autoCheckin:providerWong.checkinDisabled",
        rawMessage: "check-in unavailable",
        data: {
          success: false,
          message: "check-in unavailable",
          data: null,
        },
      })
      expect(tempWindowTriggerCheckinPageAction).not.toHaveBeenCalled()
      expect(tempWindowTurnstileFetch).not.toHaveBeenCalled()
    })

    it("keeps a pre-dispatch error failed when public status disables check-in", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockRejectedValueOnce(
        new Error("missing check-in signature header"),
      )
      mockFetchSupportCheckIn.mockResolvedValueOnce(false)

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: CHECKIN_RESULT_STATUS.FAILED,
        reasonCode: "upstream_error",
        rawMessage: "missing check-in signature header",
        messageKey: undefined,
      })
      expect(tempWindowTriggerCheckinPageAction).not.toHaveBeenCalled()
      expect(tempWindowTurnstileFetch).not.toHaveBeenCalled()
    })

    it.each([
      ["check-in endpoint unsupported", "no_provider"],
      ["unauthorized check-in request", "authentication_required"],
      ["authentication required for check-in", "authentication_required"],
      ["authenticate before check-in", "authentication_required"],
      ["permission denied for check-in", "permission_denied"],
      ["rate limit exceeded for check-in", "upstream_error"],
      ["too many requests for check-in", "upstream_error"],
    ])(
      "does not use native page check-in for blocked failure message: %s",
      async (message, expectedReason) => {
        vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
          success: false,
          message,
          data: null,
        })

        const result = await checkInForTest(mockAccount)

        expect(result).toEqual({
          status: "failed",
          reasonCode: expectedReason,
          rawMessage: message,
          messageKey: undefined,
          data: {
            success: false,
            message,
            data: null,
          },
        })
        expect(tempWindowTriggerCheckinPageAction).not.toHaveBeenCalled()
        expect(tempWindowTurnstileFetch).not.toHaveBeenCalled()
      },
    )

    it("does not use native page check-in when the API endpoint rejects POST with 405", async () => {
      const error = new ApiError("请求失败: 405", 405, "/api/user/checkin")

      vi.mocked(newApiFamilyRequests.envelope).mockRejectedValueOnce(error)

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "failed",
        reasonCode: "no_provider",
        messageKey: "autoCheckin:providerFallback.endpointNotSupported",
      })
      expect(tempWindowTriggerCheckinPageAction).not.toHaveBeenCalled()
      expect(tempWindowTurnstileFetch).not.toHaveBeenCalled()
    })

    it("refuses native page check-in when temp page identity is missing", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "missing check-in signature header",
        data: null,
      })
      vi.mocked(tempWindowTriggerCheckinPageAction).mockResolvedValueOnce({
        success: false,
        reason: "identity_missing",
        identity: null,
      })

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "failed",
        reasonCode: "authentication_required",
        messageKey: "autoCheckin:providerFallback.nativePageIdentityMissing",
        messageParams: {
          checkInUrl: "https://site.example.invalid/console/personal",
        },
        rawMessage: undefined,
        data: { success: false, reason: "identity_missing", identity: null },
      })
    })

    it("refuses native page check-in when temp page identity does not match", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "missing check-in signature header",
        data: null,
      })
      vi.mocked(tempWindowTriggerCheckinPageAction).mockResolvedValueOnce({
        success: false,
        reason: "identity_mismatch",
        identity: { userId: "456", user: { id: "456" } },
        expectedUserId: "123",
      })

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "failed",
        reasonCode: "authentication_required",
        messageKey: "autoCheckin:providerFallback.nativePageIdentityMismatch",
        messageParams: {
          checkInUrl: "https://site.example.invalid/console/personal",
        },
        rawMessage: undefined,
        data: expect.objectContaining({
          reason: "identity_mismatch",
          expectedUserId: "123",
        }),
      })
    })

    it("returns manual-required messaging when native page trigger target is missing", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "missing check-in signature header",
        data: null,
      })
      vi.mocked(tempWindowTriggerCheckinPageAction).mockResolvedValueOnce({
        success: false,
        reason: "target_not_found",
        identity: { userId: "123", user: { id: "123" } },
        trigger: {
          status: "target_not_found",
          clicked: false,
          reason: "noTarget",
          detection: {
            hasTurnstile: false,
            reasons: [],
            score: 0,
            title: "Check in",
            url: "https://site.example.invalid/console/personal",
          },
        },
      })

      const result = await checkInForTest(mockAccount)

      expect(result.status).toBe("failed")
      expect(result.messageKey).toBe(
        "autoCheckin:providerFallback.nativePageTargetNotFound",
      )
      expect(result.messageParams).toEqual({
        checkInUrl: "https://site.example.invalid/console/personal",
      })
      expect(result.rawMessage).toBeUndefined()
    })

    it("maps throttled native page actions to trigger failure messaging", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "missing check-in signature header",
        data: null,
      })
      vi.mocked(tempWindowTriggerCheckinPageAction).mockResolvedValueOnce({
        success: false,
        reason: "throttled",
        error: "native action recently attempted",
        identity: { userId: "123", user: { id: "123" } },
      })

      const result = await checkInForTest(mockAccount)

      expect(result.status).toBe("failed")
      expect(result.messageKey).toBe(
        "autoCheckin:providerFallback.nativePageTriggerFailed",
      )
      expect(result.messageParams).toEqual({
        checkInUrl: "https://site.example.invalid/console/personal",
      })
      expect(result.rawMessage).toBe("native action recently attempted")
      expect(result.rawMessage).not.toBe("missing check-in signature header")
    })

    it("returns native trigger failure messaging when native page action rejects after response signature failure", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "missing check-in signature header",
        data: null,
      })
      vi.mocked(tempWindowTriggerCheckinPageAction).mockRejectedValueOnce(
        new Error("temp window closed"),
      )

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        reasonCode: "checkin_page_unavailable",
        status: "failed",
        messageKey: "autoCheckin:providerFallback.nativePageTriggerFailed",
        messageParams: {
          checkInUrl: "https://site.example.invalid/console/personal",
        },
        rawMessage: "temp window closed",
      })
    })

    it("returns manual-required messaging when native click is not confirmed by status polling", async () => {
      vi.useFakeTimers()

      try {
        vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
          success: false,
          message: "missing check-in signature header",
          data: null,
        })
        vi.mocked(tempWindowTriggerCheckinPageAction).mockResolvedValueOnce({
          success: true,
          reason: "clicked",
          identity: { userId: "123", user: { id: "123" } },
          trigger: {
            status: "clicked",
            clicked: true,
            reason: "clicked",
            detection: {
              hasTurnstile: false,
              reasons: [],
              score: 0,
              title: "Check in",
              url: "https://site.example.invalid/console/personal",
            },
          },
        })
        vi.mocked(newApiFamilyRequests.data).mockResolvedValue({
          stats: { checked_in_today: false },
        } as any)

        const resultPromise = checkInForTest(mockAccount)
        await vi.advanceTimersByTimeAsync(9_000)
        const result = await resultPromise

        expect(result.status).toBe("failed")
        expect(result.reasonCode).toBe("checkin_unconfirmed")
        // Whether that may be retried is the policy's decision, asserted in
        // resultPolicy.test.ts from the reason code alone.
        expect(result.messageKey).toBe(
          "autoCheckin:providerFallback.nativePageStatusUnconfirmed",
        )
        expect(result.messageParams).toEqual({
          checkInUrl: "https://site.example.invalid/console/personal",
        })
        expect(result.rawMessage).toBeUndefined()
      } finally {
        vi.useRealTimers()
      }
    })

    it("does not add native page identity matching to Turnstile replay failures", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token invalid",
        data: null,
      })
      vi.mocked(isAllowedIncognitoAccess).mockResolvedValueOnce(false)
      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: false,
        error: "Turnstile token not available",
        turnstile: {
          status: "timeout",
          hasTurnstile: true,
          identityStatus: "verified",
        },
      })
      vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
        stats: { checked_in_today: false },
      } as any)

      const result = await checkInForTest(mockAccount)

      expect(result.status).toBe("failed")
      expect(tempWindowTurnstileFetch).toHaveBeenCalledTimes(1)
      expect(tempWindowTriggerCheckinPageAction).not.toHaveBeenCalled()
    })

    it("uses the current Nianhua origin for Turnstile and readback", async () => {
      const account = {
        ...mockAccount,
        site_url: "https://newapi.makelove.cloud",
      }
      vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
        "https://newapi.makelove.cloud/profile",
      )
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token invalid",
        data: null,
      })
      mockCheckInStatusSequence(false, false)
      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: false,
        error: "Turnstile token not available",
        turnstile: { status: "timeout", hasTurnstile: true },
      })

      await expect(checkInForTest(account)).resolves.toMatchObject({
        status: "failed",
        reasonCode: "manual_verification_required",
      })
      expect(tempWindowTurnstileFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          originUrl: "https://us-3.nianhuaapi.com",
          pageUrl: "https://us-3.nianhuaapi.com/profile",
          fetchUrl: "https://us-3.nianhuaapi.com/api/user/checkin",
          turnstilePreTrigger: { kind: "checkinButton" },
          turnstileTimeoutMs: 30_000,
          suppressMinimize: true,
        }),
      )
      expect(
        vi.mocked(tempWindowTurnstileFetch).mock.calls[0]?.[0].useIncognito,
      ).toBeUndefined()
      expect(
        vi.mocked(newApiFamilyRequests.data).mock.calls[1]?.[0],
      ).toMatchObject({
        baseUrl: "https://us-3.nianhuaapi.com",
      })
      expect(tempWindowTriggerCheckinPageAction).not.toHaveBeenCalled()
    })

    it("uses an already logged-in Nianhua tab and checks its account before waiting for Turnstile", async () => {
      const account = {
        ...mockAccount,
        site_url: "https://newapi.makelove.cloud",
      }
      mockFetchSupportCheckIn.mockResolvedValueOnce(true)
      vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
        "https://newapi.makelove.cloud/profile",
      )
      vi.mocked(getAllTabs).mockResolvedValue([
        {
          id: 99,
          windowId: 7,
          active: false,
          url: "https://us-3.nianhuaapi.com/profile",
        } as browser.tabs.Tab,
        {
          id: 98,
          windowId: 7,
          active: true,
          url: "https://example.com/",
        } as browser.tabs.Tab,
      ])
      vi.mocked(getAllWindows).mockResolvedValue([
        { id: 8, focused: true } as browser.windows.Window,
      ])
      vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue("123")
      vi.mocked(updateTab).mockResolvedValue(undefined as any)
      vi.mocked(sendTabMessageWithRetry).mockResolvedValue({
        success: true,
        token: null,
        status: "timeout",
      })
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token 为空",
        data: null,
      })
      mockCheckInStatusSequence(false, false)

      await expect(checkInForTest(account)).resolves.toMatchObject({
        status: "failed",
        reasonCode: "manual_verification_required",
        messageKey: "autoCheckin:providerFallback.turnstileAutomationStopped",
      })
      expect(readAccountBrowserIdentityFromTab).toHaveBeenCalledWith(
        expect.objectContaining({
          tabId: 99,
          candidateUserIds: ["123"],
        }),
      )
      expect(sendTabMessageWithRetry).toHaveBeenCalledWith(
        99,
        expect.objectContaining({ action: "waitForTurnstileToken" }),
        { maxAttempts: 1, frameId: 0 },
      )
      expect(clickTurnstileWithBrowserRelay).toHaveBeenCalledWith(
        expect.objectContaining({
          pageUrl: "https://us-3.nianhuaapi.com/profile",
          signal: expect.any(AbortSignal),
        }),
      )
      expect(focusTab).toHaveBeenCalledWith(expect.objectContaining({ id: 99 }))
      expect(vi.mocked(focusTab).mock.invocationCallOrder[0]!).toBeLessThan(
        vi.mocked(readAccountBrowserIdentityFromTab).mock
          .invocationCallOrder[0]!,
      )
      expect(updateTab).toHaveBeenCalledWith(98, { active: true })
      expect(updateWindow).toHaveBeenCalledWith(8, { focused: true })
      expect(vi.mocked(focusTab).mock.invocationCallOrder[0]!).toBeLessThan(
        vi.mocked(sendTabMessageWithRetry).mock.invocationCallOrder[0]!,
      )
      expect(newApiFamilyRequests.envelope).not.toHaveBeenCalled()
      expect(tempWindowTurnstileFetch).not.toHaveBeenCalled()
    })

    it.each(
      ["https://seekai.cc", "https://us-3.nianhuaapi.com"].flatMap((origin) => [
        { origin, existing: true, alreadyChecked: false },
        { origin, existing: false, alreadyChecked: false },
        { origin, existing: false, alreadyChecked: true },
      ]),
    )(
      "uses one verified page for $origin (existing=$existing, alreadyChecked=$alreadyChecked)",
      async ({ origin, existing, alreadyChecked }) => {
        const account = {
          ...mockAccount,
          site_url: origin,
          checkIn: createCompatibilityCheckInConfig({
            siteType: SITE_TYPES.NEW_API,
            supported: true,
            automaticExecutionEnabled: true,
          }),
        }
        const before = structuredClone(account)
        vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
          `${origin}/profile`,
        )
        let opened = existing
        const tab = {
          id: 101,
          windowId: 7,
          active: true,
          url: `${origin}/profile`,
          status: "complete",
          incognito: false,
        } as browser.tabs.Tab
        vi.mocked(getAllTabs).mockImplementation(async () =>
          opened ? [tab] : [],
        )
        vi.mocked(getAllWindows).mockResolvedValue([
          { id: 7, focused: true, incognito: false },
        ] as browser.windows.Window[])
        vi.mocked(createTab).mockImplementation(async () => {
          opened = true
          return tab
        })
        vi.mocked(getTab).mockResolvedValue(tab)
        vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue(null)
        vi.mocked(clickTurnstileWithBrowserRelay).mockResolvedValue("clicked")
        let statusReads = 0
        vi.mocked(sendTabMessageWithRetry).mockImplementation(
          async (_tab, request) => {
            const message = request as any
            if (message.action === "personalSiteCheckinReady")
              return { ready: true }
            if (message.action === "getUserFromLocalStorage")
              return {
                success: true,
                data: {
                  userId: "123",
                  siteTypeHint: SITE_TYPES.NEW_API,
                  transientAuth: {
                    kind: "new_api_dashboard_bearer",
                    origin,
                    token: "temporary-bearer",
                    expiresAt: Date.now() / 1000 + 600,
                    sessionId: "session",
                  },
                },
              }
            if (message.action === "waitForTurnstileToken")
              return { success: true, token: null, status: "timeout" }
            if (new URL(message.fetchUrl).pathname === "/api/user/self")
              return {
                success: true,
                data: { success: true, data: { id: 123 } },
              }
            statusReads++
            return {
              success: true,
              data: {
                success: true,
                data: {
                  enabled: true,
                  stats: {
                    checked_in_today: alreadyChecked || statusReads > 2,
                  },
                },
              },
            }
          },
        )
        await expect(
          executeSelectedCheckIn({
            account,
            globalAutomaticExecutionEnabled: true,
            context: DEFAULT_PROVIDER_CONTEXT,
          }),
        ).resolves.toMatchObject(
          alreadyChecked
            ? { kind: "skipped", reason: "already_checked" }
            : {
                kind: "executed",
                result: { status: "already_checked" },
              },
        )
        expect(createTab).toHaveBeenCalledTimes(existing ? 0 : 1)
        expect(removeTab).toHaveBeenCalledTimes(existing ? 0 : 1)
        expect(clickTurnstileWithBrowserRelay).toHaveBeenCalledTimes(
          alreadyChecked ? 0 : 1,
        )
        const fetchMessages = vi
          .mocked(sendTabMessageWithRetry)
          .mock.calls.map(([, message]) => message as any)
          .filter((message) => message.fetchUrl)
        // A completed attempt re-reads the same page once more before the
        // result is accepted. That read is GET-only.
        expect(fetchMessages).toHaveLength(alreadyChecked ? 2 : 7)
        for (const message of fetchMessages)
          expect(message).toMatchObject({
            expectedOrigin: origin,
            fetchOptions: {
              method: "GET",
              headers: { Authorization: "Bearer temporary-bearer" },
            },
          })
        expect(newApiFamilyRequests.envelope).not.toHaveBeenCalled()
        expect(newApiFamilyRequests.data).not.toHaveBeenCalled()
        expect(account).toEqual(before)
      },
    )

    it("does not check in on an existing SeekAI tab with a different account", async () => {
      const account = { ...mockAccount, site_url: "https://seekai.cc" }
      vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
        "https://seekai.cc/profile",
      )
      vi.mocked(getAllTabs).mockResolvedValue([
        { id: 100, url: "https://seekai.cc/profile" } as browser.tabs.Tab,
      ])
      vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue(
        "other-user",
      )

      await expect(checkInForTest(account)).resolves.toMatchObject({
        status: "failed",
        reasonCode: "authentication_required",
      })
      expect(sendTabMessageWithRetry).not.toHaveBeenCalled()
      expect(clickTurnstileWithBrowserRelay).not.toHaveBeenCalled()
      expect(newApiFamilyRequests.envelope).not.toHaveBeenCalled()
    })

    it.each(["clicked", "click_unknown", "page_triggered"] as const)(
      "does not submit a second POST after SeekAI input outcome %s",
      async (outcome) => {
        vi.useFakeTimers()
        const account = { ...mockAccount, site_url: "https://seekai.cc" }
        vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
          "https://seekai.cc/profile",
        )
        vi.mocked(getAllTabs).mockResolvedValue([
          {
            id: 101,
            windowId: 7,
            active: true,
            url: "https://seekai.cc/profile",
          } as browser.tabs.Tab,
        ])
        vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue("123")
        vi.mocked(clickTurnstileWithBrowserRelay).mockResolvedValue(
          outcome === "page_triggered" ? "click_failed" : outcome,
        )
        vi.mocked(sendTabMessageWithRetry).mockResolvedValue({
          success: true,
          token: "site-owned-token",
          ...(outcome === "page_triggered"
            ? {
                preTrigger: {
                  status: "clicked",
                  clicked: true,
                  reason: "clicked",
                },
              }
            : {}),
        })
        mockCheckInStatusSequence(false, false)

        const pending = expect(checkInForTest(account)).resolves.toMatchObject({
          status: "uncertain",
          reasonCode: "checkin_unconfirmed",
        })
        await vi.runAllTimersAsync()
        await pending
        expect(sendTabMessageWithRetry).toHaveBeenCalledTimes(1)
        expect(newApiFamilyRequests.envelope).not.toHaveBeenCalled()
      },
    )

    it("waits for SeekAI Turnstile token before reporting check-in success", async () => {
      const account = { ...mockAccount, site_url: "https://seekai.cc" }
      vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
        "https://seekai.cc/profile",
      )
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token invalid",
        data: null,
      })
      mockCheckInStatusSequence(false, true)
      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: true,
        status: 200,
        headers: {},
        data: { success: true, message: "签到成功" },
        turnstile: {
          status: "token_obtained",
          hasTurnstile: true,
          identityStatus: "verified",
        },
      })

      await expect(checkInForTest(account)).resolves.toMatchObject({
        status: "success",
      })
      expect(tempWindowTurnstileFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          pageUrl: "https://seekai.cc/profile",
          fetchUrl: "https://seekai.cc/api/user/checkin",
          turnstilePreTrigger: { kind: "checkinButton" },
        }),
      )
      expect(tempWindowTriggerCheckinPageAction).not.toHaveBeenCalled()
    })

    it("keeps a token-backed SeekAI submission uncertain until status readback confirms it", async () => {
      const account = { ...mockAccount, site_url: "https://seekai.cc" }
      vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
        "https://seekai.cc/profile",
      )
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token invalid",
        data: null,
      })
      mockCheckInStatusSequence(false, false)
      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: true,
        status: 200,
        headers: {},
        data: { success: true, message: "签到成功" },
        turnstile: {
          status: "token_obtained",
          hasTurnstile: true,
          identityStatus: "verified",
        },
      })

      await expect(checkInForTest(account)).resolves.toMatchObject({
        status: "uncertain",
        reasonCode: "checkin_unconfirmed",
      })
      expect(tempWindowTurnstileFetch).toHaveBeenCalledTimes(1)
    })

    it("recognizes SeekAI check-in when the page consumed the token before assisted replay", async () => {
      const account = { ...mockAccount, site_url: "https://seekai.cc" }
      vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
        "https://seekai.cc/profile",
      )
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token invalid",
        data: null,
      })
      mockCheckInStatusSequence(false, true)
      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: false,
        error: "Turnstile token already used",
        turnstile: {
          status: "token_obtained",
          hasTurnstile: true,
          identityStatus: "verified",
        },
      })

      await expect(checkInForTest(account)).resolves.toMatchObject({
        status: "already_checked",
      })
      expect(tempWindowTurnstileFetch).toHaveBeenCalledTimes(1)
    })

    it("requires a Turnstile token instead of treating a page click as proof", async () => {
      const account = { ...mockAccount, site_url: "https://seekai.cc" }
      vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
        "https://seekai.cc/profile",
      )
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token invalid",
        data: null,
      })
      mockCheckInStatusSequence(false, false)
      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: true,
        status: 200,
        headers: {},
        data: { success: true, message: "签到成功" },
        turnstile: {
          status: "timeout",
          hasTurnstile: true,
          identityStatus: "verified",
        },
      })

      await expect(checkInForTest(account)).resolves.toMatchObject({
        status: "failed",
        reasonCode: "manual_verification_required",
      })
      expect(tempWindowTriggerCheckinPageAction).not.toHaveBeenCalled()
    })

    it("stops before clicking SeekAI's page when browser identity differs", async () => {
      const account = { ...mockAccount, site_url: "https://seekai.cc" }
      vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
        "https://seekai.cc/profile",
      )
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token invalid",
        data: null,
      })
      mockCheckInStatusSequence(false)
      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: false,
        turnstile: {
          status: "error",
          hasTurnstile: false,
          identityStatus: "mismatch",
        },
      })

      await expect(checkInForTest(account)).resolves.toMatchObject({
        status: "failed",
        reasonCode: "authentication_required",
        messageParams: { checkInUrl: "https://seekai.cc/profile" },
      })
      expect(tempWindowTurnstileFetch).toHaveBeenCalledTimes(1)
      expect(tempWindowTriggerCheckinPageAction).not.toHaveBeenCalled()
    })

    it("uses native page check-in for thrown dynamic signature errors", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockRejectedValueOnce(
        new Error("missing check-in signature header"),
      )
      vi.mocked(tempWindowTriggerCheckinPageAction).mockResolvedValueOnce({
        success: true,
        reason: "clicked",
        identity: { userId: "123", user: { id: "123" } },
      })
      vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
        stats: { checked_in_today: true },
      } as any)

      const result = await checkInForTest(mockAccount)

      expect(result.status).toBe("already_checked")
      expect(tempWindowTriggerCheckinPageAction).toHaveBeenCalledTimes(1)
    })

    it("does not start a second mutation after a dispatched request loses its result", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockRejectedValueOnce(
        new Error("missing check-in signature header"),
      )
      const mutationLifecycle = createAutoCheckinMutationLifecycle()
      mutationLifecycle.onDispatch()

      const result = await checkInForTest(mockAccount, {
        ...DEFAULT_PROVIDER_CONTEXT,
        mutationLifecycle,
      })

      expect(result).toMatchObject({
        status: CHECKIN_RESULT_STATUS.UNCERTAIN,
        rawMessage: "missing check-in signature header",
      })
      expect(newApiFamilyRequests.data).not.toHaveBeenCalled()
      expect(tempWindowTriggerCheckinPageAction).not.toHaveBeenCalled()
      expect(tempWindowTurnstileFetch).not.toHaveBeenCalled()
    })

    it("returns native trigger failure messaging when native page action rejects after thrown signature error", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockRejectedValueOnce(
        new Error("missing check-in signature header"),
      )
      vi.mocked(tempWindowTriggerCheckinPageAction).mockRejectedValueOnce(
        new Error("native page unavailable"),
      )

      await expect(checkInForTest(mockAccount)).resolves.toEqual({
        status: "failed",
        reasonCode: "checkin_page_unavailable",
        messageKey: "autoCheckin:providerFallback.nativePageTriggerFailed",
        messageParams: {
          checkInUrl: "https://site.example.invalid/console/personal",
        },
        rawMessage: "native page unavailable",
      })
    })

    it("returns the default success message key when the upstream check-in succeeds without a message", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: true,
        message: "",
        data: { checkin_date: "2026-01-01", quota_awarded: 1 },
      })
      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "success",
        rawMessage: undefined,
        messageKey: "autoCheckin:providerFallback.checkinSuccessful",
        data: { checkin_date: "2026-01-01", quota_awarded: 1 },
      })
      expect(
        vi.mocked(newApiFamilyRequests.envelope).mock.calls[0]?.[0],
      ).toMatchObject({
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Background,
      })
    })

    it("treats upstream already-checked responses as already_checked results", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "今日已签到",
        data: { checkin_date: "2026-01-01" },
      })

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "already_checked",
        rawMessage: "今日已签到",
        data: { checkin_date: "2026-01-01" },
      })
    })

    it("uses status readback to recognize already checked independently of error copy", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "No action is necessary today",
        data: null,
      })
      mockFetchSupportCheckIn.mockResolvedValueOnce(true)
      vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
        enabled: true,
        stats: { checked_in_today: true },
      } as any)

      await expect(checkInForTest(mockAccount)).resolves.toEqual({
        status: "already_checked",
        rawMessage: "No action is necessary today",
        data: null,
      })
      expect(tempWindowTriggerCheckinPageAction).not.toHaveBeenCalled()
      expect(tempWindowTurnstileFetch).not.toHaveBeenCalled()
    })

    it("uses an incognito Turnstile temp context first for access-token accounts", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token 为空",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: true,
        status: 200,
        headers: {},
        data: {
          success: true,
          message: "签到成功",
          data: { checkin_date: "2026-01-01", quota_awarded: 1 },
        },
        turnstile: { status: "token_obtained", hasTurnstile: true },
      })
      vi.mocked(isAllowedIncognitoAccess).mockResolvedValueOnce(true)

      const account = {
        ...mockAccount,
        checkIn: {
          ...mockAccount.checkIn,
          customCheckIn: { url: "https://site.example.invalid/custom-checkin" },
        },
      }

      const result = await checkInForTest(account)

      expect(result.status).toBe("success")
      expect(tempWindowTurnstileFetch).toHaveBeenCalledTimes(1)
      expect(tempWindowTurnstileFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          originUrl: "https://site.example.invalid",
          pageUrl: "https://site.example.invalid/console/personal",
          fetchUrl: "https://site.example.invalid/api/user/checkin",
          responseType: "json",
          authType: AuthTypeEnum.AccessToken,
          useIncognito: true,
          turnstileTimeoutMs: 12000,
          turnstilePreTrigger: { kind: "checkinButton" },
        }),
      )
    })

    it("uses the theme-aware New API route for Turnstile-assisted verification pages", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token 为空",
        data: null,
      })
      vi.mocked(isAllowedIncognitoAccess).mockResolvedValueOnce(false)
      vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValueOnce(
        "https://site.example.invalid/profile",
      )
      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: false,
        error: "need manual verification",
        turnstile: { status: "timeout", hasTurnstile: true },
      })

      await checkInForTest(mockAccount)

      expect(resolveAccountSiteRouteUrl).toHaveBeenCalledWith(
        {
          baseUrl: "https://site.example.invalid",
          siteType: SITE_TYPES.NEW_API,
        },
        SITE_ROUTE_KINDS.CheckIn,
      )
      expect(tempWindowTurnstileFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          pageUrl: "https://site.example.invalid/profile",
        }),
      )
    })

    it("falls back to normal Turnstile temp context when access-token incognito access is unavailable", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token 为空",
        data: null,
      })
      vi.mocked(isAllowedIncognitoAccess).mockResolvedValueOnce(false)
      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: true,
        status: 200,
        headers: {},
        data: {
          success: true,
          message: "签到成功",
          data: { checkin_date: "2026-01-01", quota_awarded: 1 },
        },
        turnstile: { status: "token_obtained", hasTurnstile: true },
      })

      const result = await checkInForTest(mockAccount)

      expect(result.status).toBe("success")
      expect(tempWindowTurnstileFetch).toHaveBeenCalledTimes(1)
      expect(tempWindowTurnstileFetch).toHaveBeenCalledWith(
        expect.not.objectContaining({ useIncognito: true }),
      )
    })

    it("defaults missing authType to AccessToken for direct check-in requests", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: true,
        message: "签到成功",
        data: { checkin_date: "2026-01-01", quota_awarded: 1 },
      })

      await checkInForTest({
        ...mockAccount,
        authType: undefined as any,
      })

      expect(newApiFamilyRequests.envelope).toHaveBeenCalledWith(
        expect.objectContaining({
          auth: expect.objectContaining({
            authType: AuthTypeEnum.AccessToken,
          }),
        }),
        expect.any(Object),
      )
    })

    it("uses cookie-auth temp-context options when Turnstile assistance runs for cookie-auth accounts", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile verify failed",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: false,
        error: "need manual verification",
        turnstile: { status: "timeout", hasTurnstile: true },
      })

      vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
        stats: { checked_in_today: false },
      } as any)

      const account = {
        ...mockAccount,
        authType: AuthTypeEnum.Cookie,
        cookieAuth: { sessionCookie: "session=abc" },
        account_info: { ...mockAccount.account_info, access_token: "" },
        checkIn: {
          ...mockAccount.checkIn,
          customCheckIn: {
            turnstilePreTrigger: {
              kind: "clickSelector" as const,
              selector: "#checkin",
            },
          },
        },
      }

      await checkInForTest(account)

      expect(tempWindowTurnstileFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          authType: AuthTypeEnum.Cookie,
          cookieAuthSessionCookie: "session=abc",
          turnstilePreTrigger: {
            kind: "clickSelector",
            selector: "#checkin",
          },
          fetchOptions: expect.objectContaining({
            credentials: "include",
          }),
        }),
      )
      expect(tempWindowTurnstileFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          fetchOptions: expect.objectContaining({
            headers: expect.not.objectContaining({
              Authorization: expect.anything(),
            }),
          }),
        }),
      )
    })

    it("returns manual-required messaging with the site check-in URL when Turnstile token cannot be obtained", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile 校验失败，请刷新重试！",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: false,
        error: "Turnstile token not available",
        turnstile: { status: "timeout", hasTurnstile: true },
      })

      vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
        stats: { checked_in_today: false },
      } as any)

      const account = {
        ...mockAccount,
        checkIn: {
          ...mockAccount.checkIn,
          customCheckIn: { url: "https://site.example.invalid/custom-checkin" },
        },
      }

      const result = await checkInForTest(account)

      expect(result.status).toBe("failed")
      expect(result.messageKey).toBe(
        "autoCheckin:providerFallback.turnstileManualRequired",
      )
      expect(result.messageParams?.checkInUrl).toBe(
        "https://site.example.invalid/console/personal",
      )
    })

    it("returns already-checked when Turnstile token is missing but status confirms checked_in_today", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token 为空",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: false,
        error: "Turnstile token not available",
        turnstile: { status: "not_present", hasTurnstile: false },
      })

      mockCheckInStatusSequence(false, true)

      const result = await checkInForTest(mockAccount)

      expect(result.status).toBe("already_checked")
      expect(result.messageKey).toBe(
        "autoCheckin:providerFallback.alreadyCheckedToday",
      )
    })

    it("returns manual-required when Turnstile assistance succeeds but still cannot obtain a usable token", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token invalid",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: true,
        status: 200,
        headers: {},
        data: {
          success: false,
          message: "",
          data: null,
        },
        turnstile: { status: "timeout", hasTurnstile: true },
      })

      vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
        stats: { checked_in_today: false },
      } as any)

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "failed",
        messageKey: "autoCheckin:providerFallback.turnstileManualRequired",
        messageParams: {
          checkInUrl: "https://site.example.invalid/console/personal",
        },
        reasonCode: "manual_verification_required",
        rawMessage: "Turnstile token invalid",
        data: {
          success: false,
          message: "",
          data: null,
        },
      })
    })

    it("returns already-checked when assisted success payload still shows a non-token-obtained Turnstile status", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile verify failed",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: true,
        status: 200,
        headers: {},
        data: {
          success: false,
          message: "manual confirmation",
          data: { checkin_date: "2026-01-01" },
        },
        turnstile: { status: "timeout", hasTurnstile: true },
      })

      mockCheckInStatusSequence(false, true)

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "already_checked",
        messageKey: "autoCheckin:providerFallback.alreadyCheckedToday",
        data: {
          success: false,
          message: "manual confirmation",
          data: { checkin_date: "2026-01-01" },
        },
      })
    })

    it("surfaces the assisted backend failure after a Turnstile token was obtained", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile verify failed",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: true,
        status: 200,
        headers: {},
        data: {
          success: false,
          message: "daily quota exhausted",
          data: null,
        },
        turnstile: { status: "token_obtained", hasTurnstile: true },
      } as any)

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "failed",
        reasonCode: "upstream_error",
        rawMessage: "daily quota exhausted",
        messageKey: undefined,
        data: {
          success: false,
          message: "daily quota exhausted",
          data: null,
        },
      })
      expect(newApiFamilyRequests.data).toHaveBeenCalledTimes(2)
    })

    it("falls back to the generic failure key when assisted replay returns no usable payload", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile verify failed",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: true,
        status: 200,
        headers: {},
        data: undefined,
        turnstile: { status: "token_obtained", hasTurnstile: true },
      } as any)

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "failed",
        reasonCode: "upstream_error",
        rawMessage: undefined,
        messageKey: "autoCheckin:providerFallback.checkinFailed",
        data: undefined,
      })
      expect(newApiFamilyRequests.data).toHaveBeenCalledTimes(2)
    })

    it("falls back to a generic failure when assisted Turnstile fetch fails after token capture without an explicit error", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token invalid",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: false,
        turnstile: { status: "token_obtained", hasTurnstile: true },
      } as any)

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        reasonCode: "upstream_error",
        status: "failed",
        rawMessage: "Turnstile token invalid",
        messageKey: "autoCheckin:providerFallback.checkinFailed",
        data: {
          success: false,
          turnstile: { status: "token_obtained", hasTurnstile: true },
        },
      })
    })

    it("uses the assisted error directly when token capture succeeds but replay still fails", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token invalid",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: false,
        error: "server rejected assisted replay",
        turnstile: { status: "token_obtained", hasTurnstile: true },
      })

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        reasonCode: "upstream_error",
        status: "failed",
        rawMessage: "server rejected assisted replay",
        messageKey: undefined,
        data: {
          success: false,
          error: "server rejected assisted replay",
          turnstile: { status: "token_obtained", hasTurnstile: true },
        },
      })
    })

    it("preserves the popup source across preferred and fallback Turnstile attempts", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token 为空",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch)
        .mockResolvedValueOnce({
          success: false,
          error: "Turnstile token not available",
          turnstile: { status: "not_present", hasTurnstile: false },
        })
        .mockResolvedValueOnce({
          success: true,
          status: 200,
          headers: {},
          data: {
            success: true,
            message: "签到成功",
            data: { checkin_date: "2026-01-01", quota_awarded: 1 },
          },
          turnstile: { status: "token_obtained", hasTurnstile: true },
        })

      vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
        stats: { checked_in_today: false },
      } as any)

      vi.mocked(isAllowedIncognitoAccess).mockResolvedValueOnce(true)

      const result = await checkInForTest(mockAccount, {
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
        protectionBypassExecution: userCommandExecution(
          PROTECTION_BYPASS_USER_COMMANDS.ManualCheckin,
        ),
      })

      expect(result.status).toBe("success")
      expect(tempWindowTurnstileFetch).toHaveBeenCalledTimes(2)
      expect(tempWindowTurnstileFetch).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          useIncognito: true,
          tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
        }),
      )
      expect(tempWindowTurnstileFetch).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
        }),
      )
      expect(
        vi.mocked(tempWindowTurnstileFetch).mock.calls[1]?.[0].useIncognito,
      ).toBeUndefined()
      expect(
        vi.mocked(newApiFamilyRequests.envelope).mock.calls[0]?.[0],
      ).toMatchObject({
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
      })
      expect(
        vi.mocked(newApiFamilyRequests.data).mock.calls[0]?.[0],
      ).toMatchObject({
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
      })
    })

    it("falls back to manual verification when the incognito retry still cannot complete the assisted request", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token 为空",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch)
        .mockResolvedValueOnce({
          success: false,
          error: "Turnstile token not available",
          turnstile: { status: "not_present", hasTurnstile: false },
        })
        .mockResolvedValueOnce({
          success: false,
          error: "incognito replay failed",
          turnstile: { status: "error", hasTurnstile: true },
        })

      vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
        stats: { checked_in_today: false },
      } as any)
      vi.mocked(isAllowedIncognitoAccess).mockResolvedValueOnce(true)

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "failed",
        messageKey: "autoCheckin:providerFallback.turnstileManualRequired",
        messageParams: {
          checkInUrl: "https://site.example.invalid/console/personal",
        },
        reasonCode: "manual_verification_required",
        rawMessage: "Turnstile token not available",
        data: {
          success: false,
          error: "Turnstile token not available",
          turnstile: { status: "not_present", hasTurnstile: false },
        },
      })
    })

    it("prompts to enable incognito access when incognito retry is needed but extension is not allowed in incognito", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token 为空",
        data: null,
      })

      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
        success: false,
        error: "Turnstile token not available",
        turnstile: { status: "not_present", hasTurnstile: false },
      })

      vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
        stats: { checked_in_today: false },
      } as any)

      vi.mocked(isAllowedIncognitoAccess).mockResolvedValueOnce(false)

      const result = await checkInForTest(mockAccount)

      expect(result.status).toBe("failed")
      expect(result.messageKey).toBe(
        "autoCheckin:providerFallback.turnstileIncognitoAccessRequired",
      )
      expect(result.messageParams?.checkInUrl).toBe(
        "https://site.example.invalid/console/personal",
      )
      expect(tempWindowTurnstileFetch).toHaveBeenCalledTimes(1)
    })

    it("does not trigger Turnstile flow for non-Turnstile failures", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Something went wrong",
        data: null,
      })
      vi.mocked(tempWindowTriggerCheckinPageAction).mockResolvedValueOnce({
        success: false,
        reason: "target_not_found",
        identity: { userId: "123", user: { id: "123" } },
      })

      const result = await checkInForTest(mockAccount)

      expect(result.status).toBe("failed")
      expect(tempWindowTriggerCheckinPageAction).toHaveBeenCalledTimes(1)
      expect(tempWindowTurnstileFetch).not.toHaveBeenCalled()
    })

    it("does not treat every Turnstile mention as a Turnstile-required failure", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile challenge rendered on page",
        data: { reason: "manual step still needed" },
      })

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "failed",
        reasonCode: "manual_verification_required",
        rawMessage: "Turnstile challenge rendered on page",
        messageKey: undefined,
        data: {
          success: false,
          message: "Turnstile challenge rendered on page",
          data: { reason: "manual step still needed" },
        },
      })
      expect(tempWindowTurnstileFetch).not.toHaveBeenCalled()
    })

    it("maps endpoint-style errors from the direct request to endpoint-not-supported", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockRejectedValueOnce({
        statusCode: 404,
        message: "Not found",
      })

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        status: "failed",
        messageKey: "autoCheckin:providerFallback.endpointNotSupported",
        reasonCode: "no_provider",
      })
    })

    it("returns a generic failed result when the Turnstile-assisted fetch cannot start", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "Turnstile token invalid",
        data: null,
      })
      vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce(null as any)

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        reasonCode: "checkin_page_unavailable",
        status: "failed",
        messageKey: "autoCheckin:providerFallback.checkinFailed",
        rawMessage: "Turnstile token invalid",
        data: undefined,
      })
    })

    it("uses the generic failure key when the direct request fails without any upstream message", async () => {
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "",
        data: { details: "unknown failure" },
      })

      const result = await checkInForTest(mockAccount)

      expect(result).toEqual({
        reasonCode: "upstream_error",
        status: "failed",
        rawMessage: undefined,
        messageKey: "autoCheckin:providerFallback.checkinFailed",
        data: {
          success: false,
          message: "",
          data: { details: "unknown failure" },
        },
      })
    })
  })
})
