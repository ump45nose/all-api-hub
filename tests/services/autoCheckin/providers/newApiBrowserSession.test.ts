import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { SITE_TYPES } from "~/constants/siteType"
import {
  canCloseCreatedCheckInTab,
  pollNewApiBrowserCheckInStatus,
  prepareNewApiBrowserPage,
  resolveNewApiBrowserSession,
  withFocusedTab,
} from "~/services/checkin/autoCheckin/providers/newApiBrowserSession"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import {
  createTab,
  focusTab,
  getAllTabs,
  getTab,
  reloadTab,
  removeTab,
  updateTab,
} from "~/utils/browser/tabs"
import { getAllWindows, updateWindow } from "~/utils/browser/windows"
import { buildCheckInConfig } from "~~/tests/test-utils/checkIn"
import { buildSiteAccount } from "~~/tests/test-utils/factories"

vi.mock("~/utils/browser/tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/utils/browser/tabs")>()),
  createTab: vi.fn(),
  focusTab: vi.fn(),
  getAllTabs: vi.fn(),
  removeTab: vi.fn(),
  reloadTab: vi.fn(),
  getTab: vi.fn(),
  updateTab: vi.fn(),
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

const params = {
  tabId: 101,
  pageUrl: "https://seekai.cc/profile",
  account: buildSiteAccount({ site_type: SITE_TYPES.NEW_API }),
  expectedUserId: "123",
}
const mockSend = vi.mocked(sendTabMessageWithRetry)

function extraction(auth: Record<string, unknown> = {}, userId = "123") {
  return {
    success: true,
    data: {
      userId,
      user: { id: userId },
      siteTypeHint: SITE_TYPES.NEW_API,
      transientAuth: {
        kind: "new_api_dashboard_bearer",
        token: "temporary-bearer",
        expiresAt: Date.now() / 1000 + 600,
        sessionId: "current-session",
        origin: "https://seekai.cc",
        ...auth,
      },
    },
  }
}
function response(data: object) {
  return { success: true, data: { success: true, data } }
}

beforeEach(() => vi.resetAllMocks())
afterEach(() => vi.useRealTimers())

describe("New API browser session check-in", () => {
  it("recovers a missing content receiver before extracting a fresh session", async () => {
    mockSend
      .mockRejectedValueOnce(
        new Error(
          "Could not establish connection. Receiving end does not exist.",
        ),
      )
      .mockResolvedValueOnce(extraction())
      .mockResolvedValueOnce(response({ id: 123 }))
    vi.mocked(getTab).mockResolvedValue({
      url: params.pageUrl,
      status: "complete",
    } as browser.tabs.Tab)
    expect(await resolveNewApiBrowserSession(params)).not.toBeNull()
    expect(reloadTab).toHaveBeenCalledExactlyOnceWith(params.tabId)
    expect(mockSend).toHaveBeenCalledTimes(3)
  })

  it("does not refresh another origin after recovering the receiver", async () => {
    mockSend.mockRejectedValueOnce(new Error("Receiving end does not exist"))
    vi.mocked(getTab).mockResolvedValue({
      url: "https://other.example/profile",
      status: "complete",
    } as browser.tabs.Tab)
    expect(await resolveNewApiBrowserSession(params)).toBeNull()
    expect(mockSend).toHaveBeenCalledTimes(1)
  })

  it("does not reload or retry an authentication failure", async () => {
    mockSend.mockResolvedValueOnce({ success: false })
    expect(await resolveNewApiBrowserSession(params)).toBeNull()
    expect(reloadTab).not.toHaveBeenCalled()
    expect(mockSend).toHaveBeenCalledTimes(1)
  })

  it("verifies the session on the same origin and reads status with its transient bearer", async () => {
    const before = structuredClone(params.account)
    mockSend
      .mockResolvedValueOnce(extraction())
      .mockResolvedValueOnce(response({ id: 123 }))
      .mockResolvedValueOnce(
        response({ enabled: true, stats: { checked_in_today: false } }),
      )
    const session = await resolveNewApiBrowserSession(params)
    expect(session).not.toBeNull()
    expect(await session?.readStatus()).toEqual({
      enabled: true,
      checkedInToday: false,
    })
    expect(mockSend).toHaveBeenNthCalledWith(
      1,
      101,
      expect.objectContaining({
        action: "getUserFromLocalStorage",
        allowSessionProbe: true,
        expectedOrigin: "https://seekai.cc",
      }),
      { maxAttempts: 1, frameId: 0 },
    )
    for (const [, message, options] of mockSend.mock.calls.slice(1)) {
      expect(message).toMatchObject({
        expectedOrigin: "https://seekai.cc",
        fetchOptions: {
          method: "GET",
          credentials: "include",
          headers: { Authorization: "Bearer temporary-bearer" },
        },
      })
      expect(options).toEqual({ maxAttempts: 1, frameId: 0 })
    }
    expect(params.account).toEqual(before)
  })

  it.each([
    { origin: "https://other.example" },
    { expiresAt: 1 },
    { token: "" },
    { sessionId: "" },
    { kind: "unknown" },
  ])(
    "rejects an inadmissible session before fetching identity: %j",
    async (auth) => {
      mockSend.mockResolvedValueOnce(extraction(auth))
      expect(await resolveNewApiBrowserSession(params)).toBeNull()
      expect(mockSend).toHaveBeenCalledTimes(1)
    },
  )

  it("rejects a different extracted user", async () => {
    mockSend.mockResolvedValueOnce(extraction({}, "456"))
    expect(await resolveNewApiBrowserSession(params)).toBeNull()
    expect(mockSend).toHaveBeenCalledTimes(1)
  })

  it("requires server identity proof rather than accepting the extraction hint", async () => {
    mockSend
      .mockResolvedValueOnce(extraction())
      .mockResolvedValueOnce(response({ id: 456 }))
    expect(await resolveNewApiBrowserSession(params)).toBeNull()
    expect(mockSend).toHaveBeenCalledTimes(2)
  })

  it("reads status from the account's custom check-in route", async () => {
    const account = buildSiteAccount({
      site_type: SITE_TYPES.NEW_API,
      checkIn: buildCheckInConfig({
        routeOverrides: {
          "new-api:daily-checkin": {
            path: "/api/user/daily-9f3k",
            source: "manual",
            observedAt: 1,
          },
        },
      }),
    })
    mockSend
      .mockResolvedValueOnce(extraction())
      .mockResolvedValueOnce(response({ id: 123 }))
      .mockResolvedValueOnce(
        response({ enabled: true, stats: { checked_in_today: true } }),
      )
    const session = await resolveNewApiBrowserSession({ ...params, account })
    expect(await session?.readStatus()).toEqual({
      enabled: true,
      checkedInToday: true,
    })
    const statusUrl = new URL((mockSend.mock.calls[2]?.[1] as any).fetchUrl)
    expect(statusUrl.origin + statusUrl.pathname).toBe(
      "https://seekai.cc/api/user/daily-9f3k",
    )
  })

  it("does not accept an unsuccessful backend status envelope", async () => {
    mockSend
      .mockResolvedValueOnce(extraction())
      .mockResolvedValueOnce(response({ id: 123 }))
      .mockResolvedValueOnce({
        success: true,
        data: { success: false, data: { stats: { checked_in_today: true } } },
      })
    const session = await resolveNewApiBrowserSession(params)
    expect(await session?.readStatus()).toBeUndefined()
  })

  it("waits for delayed readback and stops as soon as the server confirms", async () => {
    vi.useFakeTimers()
    const read = vi
      .fn()
      .mockResolvedValueOnce({ checkedInToday: false })
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue({ checkedInToday: true })
    const pending = pollNewApiBrowserCheckInStatus(read)
    await vi.runAllTimersAsync()
    expect(await pending).toBe(true)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it("bounds polling when a dispatched mutation remains unconfirmed", async () => {
    vi.useFakeTimers()
    const read = vi.fn().mockResolvedValue({ checkedInToday: false })
    const pending = pollNewApiBrowserCheckInStatus(read)
    await vi.runAllTimersAsync()
    expect(await pending).toBe(false)
    expect(read).toHaveBeenCalledTimes(9)
  })
})

describe("withFocusedTab", () => {
  it("returns focus to the user's tab and window even when the page work fails", async () => {
    vi.mocked(getAllWindows).mockResolvedValue([
      { id: 7, focused: false },
      { id: 8, focused: true },
    ] as browser.windows.Window[])
    vi.mocked(updateTab).mockResolvedValue(undefined)
    vi.mocked(updateWindow).mockResolvedValue(null)
    const tab = { id: 101, windowId: 7, active: false } as browser.tabs.Tab
    const tabs = [
      tab,
      { id: 102, windowId: 7, active: true },
      { id: 103, windowId: 8, active: true },
    ] as browser.tabs.Tab[]

    await expect(
      withFocusedTab(tab, tabs, () => Promise.reject(new Error("page failed"))),
    ).rejects.toThrow("page failed")
    expect(focusTab).toHaveBeenCalledExactlyOnceWith(tab)
    expect(updateTab).toHaveBeenCalledExactlyOnceWith(102, { active: true })
    expect(updateWindow).toHaveBeenCalledExactlyOnceWith(8, { focused: true })
  })
})

describe("New API execution page preparation", () => {
  beforeEach(() => {
    vi.mocked(getAllTabs).mockResolvedValue([])
    vi.mocked(getAllWindows).mockResolvedValue([
      { id: 7, focused: true, incognito: false },
    ] as browser.windows.Window[])
    vi.mocked(createTab).mockResolvedValue({
      id: 101,
      url: params.pageUrl,
    } as browser.tabs.Tab)
    vi.mocked(getTab).mockResolvedValue({
      id: 101,
      url: params.pageUrl,
      status: "complete",
    } as browser.tabs.Tab)
    mockSend.mockResolvedValue({ ready: true })
  })
  it("reuses a regular-profile page without creating or closing the user's tab", async () => {
    vi.mocked(getAllTabs).mockResolvedValue([
      { id: 101, url: params.pageUrl },
    ] as browser.tabs.Tab[])
    const scope = await prepareNewApiBrowserPage(params.pageUrl)
    await scope.release()
    expect(createTab).not.toHaveBeenCalled()
    expect(removeTab).not.toHaveBeenCalled()
  })
  it("opens a missing page in a regular window and waits for its receiver", async () => {
    vi.mocked(getAllTabs).mockResolvedValue([
      { id: 55, url: params.pageUrl, incognito: true },
    ] as browser.tabs.Tab[])
    vi.mocked(getAllWindows).mockResolvedValue([
      { id: 8, focused: true, incognito: true },
      { id: 9, focused: true, incognito: false, type: "popup" },
      { id: 7, incognito: false, type: "normal" },
    ] as browser.windows.Window[])
    const scope = await prepareNewApiBrowserPage(params.pageUrl)
    expect(createTab).toHaveBeenCalledExactlyOnceWith(params.pageUrl, false, {
      windowId: 7,
    })
    expect(mockSend).toHaveBeenCalledWith(
      101,
      { action: "personalSiteCheckinReady" },
      { maxAttempts: 5, delayMs: 100, frameId: 0 },
    )
    await scope.release()
    expect(removeTab).toHaveBeenCalledExactlyOnceWith(101)
  })
  it("leaves an owned tab open if the user navigated away before cleanup", async () => {
    const scope = await prepareNewApiBrowserPage(params.pageUrl)
    vi.mocked(getTab).mockResolvedValue({
      url: "https://other.example/",
      status: "complete",
    } as browser.tabs.Tab)
    await scope.release()
    expect(removeTab).not.toHaveBeenCalled()
  })
  it.each([
    "https://seekai.cc/login",
    "https://connect.linux.do/oauth2/authorize",
  ])("closes a created page redirected to %s before check-in", async (url) => {
    vi.mocked(getTab).mockResolvedValue({
      url,
      status: "complete",
    } as browser.tabs.Tab)
    await expect(
      prepareNewApiBrowserPage("https://seekai.cc/check-in"),
    ).rejects.toThrow("checkin_page_redirected")
    expect(mockSend).not.toHaveBeenCalled()
    expect(removeTab).toHaveBeenCalledExactlyOnceWith(101)
  })
  it.each([
    ["about:blank", undefined, true],
    ["", "https://seekai.cc/auth", true],
    ["about:blank", "https://connect.linux.do/oauth2/authorize", true],
    ["about:blank", "https://github.com/", false],
    [params.pageUrl, "https://github.com/", false],
    ["https://github.com/", params.pageUrl, false],
  ] as const)(
    "checks both %s and pending %s on release",
    (url, pendingUrl, close) => {
      expect(
        canCloseCreatedCheckInTab({ url, pendingUrl }, "https://seekai.cc"),
      ).toBe(close)
    },
  )
  it("cleans up a failed receiver before any account or mutation request", async () => {
    mockSend.mockRejectedValue(new Error("Receiving end does not exist"))
    await expect(prepareNewApiBrowserPage(params.pageUrl)).rejects.toThrow()
    expect(removeTab).toHaveBeenCalledExactlyOnceWith(101)
    expect(
      mockSend.mock.calls.every(
        ([, message]) => (message as any).action === "personalSiteCheckinReady",
      ),
    ).toBe(true)
  })
  it("bounds page loading and cleans up its unchanged tab on timeout", async () => {
    vi.useFakeTimers()
    vi.mocked(getTab).mockResolvedValue({
      url: params.pageUrl,
      status: "loading",
    } as browser.tabs.Tab)
    const pending = expect(
      prepareNewApiBrowserPage(params.pageUrl),
    ).rejects.toThrow("checkin_page_load_timeout")
    await vi.runAllTimersAsync()
    await pending
    expect(removeTab).toHaveBeenCalledExactlyOnceWith(101)
    expect(mockSend).not.toHaveBeenCalled()
  })
})
