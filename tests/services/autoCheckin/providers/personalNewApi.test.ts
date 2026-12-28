import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { SITE_TYPES } from "~/constants/siteType"
import { readAccountBrowserIdentityFromTab } from "~/services/accountBrowserSession/identityReader"
import { resolveAccountSiteRouteUrl } from "~/services/accounts/utils/siteRouteResolver"
import { newApiFamilyRequests } from "~/services/apiService/newApiFamily/request"
import { openTrustedOAuthTaskTab } from "~/services/browserLogin/trustedOAuthTaskTab"
import { createCompatibilityCheckInConfig } from "~/services/checkin/autoCheckin/configuration/compatibilityConfig"
import { executeSelectedCheckIn } from "~/services/checkin/autoCheckin/methods"
import { newApiProvider } from "~/services/checkin/autoCheckin/providers/newApi"
import * as newApiBrowserSession from "~/services/checkin/autoCheckin/providers/newApiBrowserSession"
import { preparePersonalNewApiExecution } from "~/services/checkin/autoCheckin/providers/personalNewApi"
import { clickTurnstileWithBrowserRelay } from "~/services/protectionBypass/browserRelayTurnstile"
import { PROTECTION_BYPASS_USER_COMMANDS } from "~/services/protectionBypass/contracts"
import { getTrustedTaskTabId } from "~/services/protectionBypass/trustedTaskTabs"
import { AuthTypeEnum, SiteHealthStatus } from "~/types"
import { TEMP_WINDOW_REQUEST_SOURCES } from "~/types/tempWindowFetch"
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
import { formatLocalDayKey } from "~/utils/core/dayKey"
import { safeRandomUUID } from "~/utils/core/identifier"
import { userCommandExecution } from "~~/tests/services/protectionBypass/fixtures"
import { buildCheckInConfig } from "~~/tests/test-utils/checkIn"
import { buildSiteAccount } from "~~/tests/test-utils/factories"

const { mockFetchSupportCheckIn } = vi.hoisted(() => ({
  mockFetchSupportCheckIn: vi.fn(),
}))

vi.mock("~/services/browserLogin/trustedOAuthTaskTab", () => ({
  openTrustedOAuthTaskTab: vi.fn(),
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

  it.each([
    ["https://dash.free-ai.de5.net/login", true],
    ["https://connect.linux.do/oauth2/authorize", true],
    ["https://github.com/", false],
    [undefined, false],
  ] as const)("releases the trusted Fuli tab at %s", async (url, close) => {
    const origin = "https://dash.free-ai.de5.net"
    vi.mocked(openTrustedOAuthTaskTab).mockResolvedValueOnce({
      tabId: 201,
      publicTabId: "trusted-201",
    })
    vi.mocked(getTab).mockResolvedValueOnce({
      url: origin + "/profile",
      status: "complete",
    } as browser.tabs.Tab)
    vi.mocked(removeTab).mockResolvedValue(undefined)
    const scope = await preparePersonalNewApiExecution({
      ...mockAccount,
      site_url: origin,
    })
    expect(getTrustedTaskTabId(201)).toBe("trusted-201")
    if (url)
      vi.mocked(getTab).mockResolvedValueOnce({ url } as browser.tabs.Tab)
    else vi.mocked(getTab).mockRejectedValueOnce(new Error("Tab closed"))
    await scope!.release()
    expect(getTrustedTaskTabId(201)).toBeUndefined()
    if (close) expect(removeTab).toHaveBeenCalledExactlyOnceWith(201)
    else expect(removeTab).not.toHaveBeenCalled()
  })

  it.each([
    ["https://seekai.cc", "https://seekai.cc/profile"],
    ["https://dash.free-ai.de5.net", "https://dash.free-ai.de5.net/profile"],
    ["https://api.llm.pm", "https://api.llm.pm/profile"],
  ])(
    "prepares the deployment's real check-in page for %s",
    async (origin, expected) => {
      // These deployments answer their root without a check-in card and without
      // rendering Turnstile, so the prepared page must not be the root.
      vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(`${origin}/`)
      const account = {
        ...mockAccount,
        site_url: origin,
        checkIn: createCompatibilityCheckInConfig({
          siteType: SITE_TYPES.NEW_API,
          supported: true,
          automaticExecutionEnabled: true,
        }),
      }
      const prepared = vi
        .spyOn(newApiBrowserSession, "prepareNewApiBrowserPage")
        .mockResolvedValue({
          release: async () => {},
        } as never)
      try {
        const resource = await preparePersonalNewApiExecution(account as any)
        await resource?.release()
        expect(prepared).toHaveBeenCalledExactlyOnceWith(expected)
      } finally {
        prepared.mockRestore()
      }
    },
  )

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

  describe("checkIn", () => {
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
        messageKey:
          "autoCheckin:providerFallback.turnstileBrowserRelayUnavailable",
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
        // The shared reconciler accepts the provider's confirmed readback.
        expect(fetchMessages).toHaveLength(alreadyChecked ? 2 : 5)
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

    describe("authenticated Turnstile sites", () => {
      const seekaiAccount = { ...mockAccount, site_url: "https://seekai.cc" }
      const routedSeekaiAccount = {
        ...seekaiAccount,
        checkIn: buildCheckInConfig({
          automaticExecutionEnabled: true,
          routeOverrides: {
            "new-api:daily-checkin": {
              path: "/api/user/daily-9f3k",
              source: "manual",
              observedAt: 1,
            },
          },
        }),
      }
      const seekaiTab = {
        id: 101,
        windowId: 7,
        active: true,
        url: "https://seekai.cc/profile",
      } as browser.tabs.Tab

      beforeEach(() => {
        vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
          "https://seekai.cc/profile",
        )
      })

      it("reads status from the account's custom check-in route", async () => {
        vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
          stats: { checked_in_today: false },
        } as any)
        mockFetchSupportCheckIn.mockResolvedValueOnce(true)

        await expect(
          newApiProvider.getStatus!({
            account: routedSeekaiAccount,
            observedAt: 700,
          }),
        ).resolves.toEqual({
          outcome: "known",
          availability: "enabled",
          today: "not_checked",
          evidence: { source: "probe", observedAt: 700 },
        })
        expect(vi.mocked(newApiFamilyRequests.data).mock.calls[0]?.[1]).toEqual(
          {
            endpoint: expect.stringMatching(/^\/api\/user\/daily-9f3k\?month=/),
          },
        )
      })

      it("replays Turnstile on the custom route and reports the confirmed award", async () => {
        const record = {
          checkin_date: formatLocalDayKey(),
          quota_awarded: 500_000,
        }
        vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
          success: false,
          message: "Turnstile token invalid",
          data: null,
        })
        vi.mocked(newApiFamilyRequests.data)
          .mockResolvedValueOnce({
            enabled: true,
            stats: { checked_in_today: false },
          } as any)
          .mockResolvedValueOnce({
            enabled: true,
            stats: { checked_in_today: true, records: [record] },
          } as any)
        vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
          success: true,
          status: 200,
          headers: {},
          data: { success: true, message: "签到成功", data: record },
          turnstile: {
            status: "token_obtained",
            hasTurnstile: true,
            identityStatus: "verified",
          },
        })

        await expect(
          checkInForTest(routedSeekaiAccount),
        ).resolves.toMatchObject({
          status: "success",
          awards: [{ amount: { status: "known", value: "1" } }],
        })
        expect(
          vi.mocked(newApiFamilyRequests.envelope).mock.calls[0]?.[1],
        ).toMatchObject({ endpoint: "/api/user/daily-9f3k" })
        expect(tempWindowTurnstileFetch).toHaveBeenCalledWith(
          expect.objectContaining({
            fetchUrl: "https://seekai.cc/api/user/daily-9f3k",
          }),
        )
        for (const [, options] of vi.mocked(newApiFamilyRequests.data).mock
          .calls)
          expect(options).toMatchObject({
            endpoint: expect.stringMatching(/^\/api\/user\/daily-9f3k\?month=/),
          })
      })

      it("reports today's award when readback shows the check-in already happened", async () => {
        vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
          success: false,
          message: "Turnstile token invalid",
          data: null,
        })
        mockCheckInStatusSequence(false)
        vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
          enabled: true,
          stats: {
            checked_in_today: true,
            records: [
              {
                checkin_date: formatLocalDayKey(
                  new Date(Date.now() - 24 * 60 * 60 * 1000),
                ),
                quota_awarded: 100_000,
              },
              { checkin_date: formatLocalDayKey(), quota_awarded: 250_000 },
            ],
          },
        } as any)
        vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce({
          success: false,
          error: "Turnstile token not available",
          turnstile: { status: "timeout", hasTurnstile: true },
        })

        await expect(checkInForTest(seekaiAccount)).resolves.toMatchObject({
          status: "already_checked",
          awards: [{ amount: { status: "known", value: "0.5" } }],
        })
      })

      it("keeps the signed-in page copy when the Turnstile attempt yields no token", async () => {
        const assisted = {
          success: false,
          error: "Turnstile token not available",
          turnstile: { status: "timeout", hasTurnstile: true },
        } as const
        vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
          success: false,
          message: "Turnstile token invalid",
          data: null,
        })
        mockCheckInStatusSequence(false, false)
        vi.mocked(tempWindowTurnstileFetch).mockResolvedValueOnce(assisted)

        await expect(checkInForTest(seekaiAccount)).resolves.toEqual({
          status: "failed",
          reasonCode: "manual_verification_required",
          messageKey: "autoCheckin:providerFallback.turnstileManualRequired",
          messageParams: { checkInUrl: "https://seekai.cc/profile" },
          rawMessage: "Turnstile token not available",
          data: assisted,
        })
      })

      it.each([
        {
          relay: () => Promise.resolve("unavailable" as const),
          messageKey:
            "autoCheckin:providerFallback.turnstileBrowserRelayUnavailable",
        },
        {
          relay: () => Promise.reject(new Error("relay offline")),
          messageKey:
            "autoCheckin:providerFallback.turnstileBrowserRelayUnavailable",
        },
        {
          relay: () => Promise.resolve("not_found" as const),
          messageKey: "autoCheckin:providerFallback.turnstileAutomationStopped",
        },
      ])(
        "reports $messageKey when the signed-in page yields no token",
        async ({ relay, messageKey }) => {
          vi.mocked(getAllTabs).mockResolvedValue([seekaiTab])
          vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue("123")
          vi.mocked(clickTurnstileWithBrowserRelay).mockImplementation(relay)
          vi.mocked(sendTabMessageWithRetry).mockResolvedValue({
            success: true,
            token: null,
            status: "timeout",
          })
          mockCheckInStatusSequence(false, false)

          await expect(checkInForTest(seekaiAccount)).resolves.toEqual({
            status: "failed",
            reasonCode: "manual_verification_required",
            messageKey,
            messageParams: {
              checkInUrl: "https://seekai.cc/profile",
              diagnostic: expect.any(String),
            },
          })
          expect(sendTabMessageWithRetry).toHaveBeenCalledTimes(1)
          expect(newApiFamilyRequests.envelope).not.toHaveBeenCalled()
        },
      )

      it("submits the page token to the custom route and reports its award", async () => {
        vi.useFakeTimers()
        vi.mocked(getAllTabs).mockResolvedValue([seekaiTab])
        vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue("123")
        vi.mocked(clickTurnstileWithBrowserRelay).mockResolvedValue("not_found")
        let submitted = false
        vi.mocked(sendTabMessageWithRetry).mockImplementation(
          async (_tabId, message) => {
            if ((message as any).action === "waitForTurnstileToken")
              return {
                success: true,
                token: "page-token",
                status: "token_obtained",
              }
            submitted = true
            return {
              success: true,
              data: {
                success: true,
                message: "签到成功",
                data: {
                  checkin_date: formatLocalDayKey(),
                  quota_awarded: 500_000,
                },
              },
            }
          },
        )
        vi.mocked(newApiFamilyRequests.data).mockImplementation(
          async () =>
            ({
              enabled: true,
              stats: { checked_in_today: submitted },
            }) as any,
        )

        const pending = checkInForTest(routedSeekaiAccount)
        await vi.runAllTimersAsync()
        await expect(pending).resolves.toMatchObject({
          status: "success",
          awards: [{ amount: { status: "known", value: "1" } }],
        })
        const submission = vi
          .mocked(sendTabMessageWithRetry)
          .mock.calls.find(
            ([, message]) =>
              (message as any).action === "performTempWindowFetch",
          )
        const fetchUrl = new URL((submission?.[1] as any).fetchUrl)
        expect(fetchUrl.origin + fetchUrl.pathname).toBe(
          "https://seekai.cc/api/user/daily-9f3k",
        )
        expect(fetchUrl.searchParams.get("turnstile")).toBe("page-token")
        expect(newApiFamilyRequests.envelope).not.toHaveBeenCalled()
      })
    })

    it("keeps the legacy Nianhua native page fallback on the current origin", async () => {
      const account = {
        ...mockAccount,
        site_url: "https://newapi.makelove.cloud",
      }
      vi.mocked(resolveAccountSiteRouteUrl).mockResolvedValue(
        "https://newapi.makelove.cloud/profile",
      )
      vi.mocked(newApiFamilyRequests.envelope).mockResolvedValueOnce({
        success: false,
        message: "missing check-in signature header",
        data: null,
      })
      vi.mocked(tempWindowTriggerCheckinPageAction).mockResolvedValueOnce({
        success: true,
        reason: "clicked",
        identity: { userId: "123", user: { id: "123" } },
      })
      mockCheckInStatusSequence(false)
      vi.mocked(newApiFamilyRequests.data).mockResolvedValueOnce({
        enabled: true,
        stats: {
          checked_in_today: true,
          records: [
            { checkin_date: formatLocalDayKey(), quota_awarded: 500_000 },
          ],
        },
      } as any)

      await expect(checkInForTest(account)).resolves.toMatchObject({
        status: "success",
        awards: [{ amount: { status: "known", value: "1" } }],
      })
      expect(tempWindowTriggerCheckinPageAction).toHaveBeenCalledWith(
        expect.objectContaining({
          originUrl: "https://us-3.nianhuaapi.com",
          pageUrl: "https://us-3.nianhuaapi.com/profile",
        }),
      )
      expect(
        vi
          .mocked(newApiFamilyRequests.data)
          .mock.calls.map(([request]) => request.baseUrl),
      ).toEqual([
        "https://newapi.makelove.cloud",
        "https://us-3.nianhuaapi.com",
      ])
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

      const result = await checkInForTest({
        ...mockAccount,
        checkIn: {
          ...mockAccount.checkIn,
          customCheckIn: {
            ...mockAccount.checkIn.customCheckIn,
            turnstilePreTrigger: { kind: "none" },
          },
        },
      })

      expect(result).toEqual({
        confirmation: expect.objectContaining({ kind: "unavailable" }),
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
      expect(newApiFamilyRequests.envelope).toHaveBeenCalledOnce()
      expect(tempWindowTurnstileFetch).toHaveBeenCalledOnce()
    })

    it("keeps an assisted submission uncertain when the response has no usable payload", async () => {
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

      const result = await checkInForTest({
        ...mockAccount,
        checkIn: {
          ...mockAccount.checkIn,
          customCheckIn: {
            ...mockAccount.checkIn.customCheckIn,
            turnstilePreTrigger: { kind: "none" },
          },
        },
      })

      expect(result).toEqual({
        confirmation: expect.objectContaining({ kind: "unavailable" }),
        status: "uncertain",
        reasonCode: "upstream_error",
        rawMessage: undefined,
        messageKey: "autoCheckin:skipReasons.upstream_error",
        data: undefined,
      })
      expect(newApiFamilyRequests.data).toHaveBeenCalledTimes(2)
      expect(newApiFamilyRequests.envelope).toHaveBeenCalledOnce()
      expect(tempWindowTurnstileFetch).toHaveBeenCalledOnce()
    })
  })
})
