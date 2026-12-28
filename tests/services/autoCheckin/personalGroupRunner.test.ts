import { beforeEach, describe, expect, it, vi } from "vitest"

import { RuntimeActionIds } from "~/constants/runtimeActions"
import { runOneSite } from "~/services/checkin/personalGroup/runner"
import { PERSONAL_CHECKIN_SITES } from "~/services/checkin/personalGroup/siteActions"
import { TEMP_WINDOW_REQUEST_SOURCES } from "~/types/tempWindowFetch"

const recoverCheckinBrowserLoginMock = vi.hoisted(() => vi.fn())
vi.mock(
  "~/services/checkin/autoCheckin/providers/checkinBrowserLoginRecovery",
  () => ({ recoverCheckinBrowserLogin: recoverCheckinBrowserLoginMock }),
)

const {
  createTabMock,
  getAllTabsMock,
  getTabMock,
  reloadTabMock,
  removeTabMock,
  sendTabMessageWithRetryMock,
} = vi.hoisted(() => ({
  createTabMock: vi.fn(),
  getAllTabsMock: vi.fn(),
  getTabMock: vi.fn(),
  reloadTabMock: vi.fn(),
  removeTabMock: vi.fn(),
  sendTabMessageWithRetryMock: vi.fn(),
}))

vi.mock("~/utils/browser/tabs", () => ({
  createTab: createTabMock,
  getAllTabs: getAllTabsMock,
  getTab: getTabMock,
  reloadTab: reloadTabMock,
  removeTab: removeTabMock,
  updateTab: vi.fn(),
}))

vi.mock("~/utils/browser/runtimeMessages", () => ({
  sendTabMessageWithRetry: sendTabMessageWithRetryMock,
}))

vi.mock("~/utils/browser/tempWindowFetch", () => ({
  tempWindowFetch: vi.fn(),
}))

vi.mock("~/services/accountBrowserSession/identityReader", () => ({
  readAccountBrowserIdentityFromTab: vi.fn(),
}))

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const EXECUTION = {
  intent: "automatic",
  trigger: "scheduled",
  surface: TEMP_WINDOW_REQUEST_SOURCES.Background,
} as any

describe("personalGroup/runner", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getAllTabsMock.mockResolvedValue([])
    getTabMock.mockResolvedValue({ status: "complete" })
    removeTabMock.mockResolvedValue(undefined)
    reloadTabMock.mockResolvedValue(undefined)
  })

  it("serializes concurrent browser-tab check-ins and releases the queue after failures", async () => {
    let activeTabs = 0
    let maxActiveTabs = 0
    const firstGate = createDeferred<{ success: boolean; result: any }>()
    const secondGate = createDeferred<{ success: boolean; result: any }>()

    let nextTabId = 100
    createTabMock.mockImplementation(async () => {
      activeTabs += 1
      maxActiveTabs = Math.max(maxActiveTabs, activeTabs)
      return { id: nextTabId++ }
    })
    removeTabMock.mockImplementation(async () => {
      activeTabs -= 1
    })

    const gates = [firstGate, secondGate]
    sendTabMessageWithRetryMock.mockImplementation((_tabId, message) => {
      if (message.action === RuntimeActionIds.ContentPersonalSiteCheckinReady)
        return Promise.resolve({ ready: true })
      return gates.shift()!.promise
    })

    const firstRun = runOneSite(
      PERSONAL_CHECKIN_SITES.FortyTwo,
      EXECUTION,
      TEMP_WINDOW_REQUEST_SOURCES.Background,
    )
    const secondRun = runOneSite(
      PERSONAL_CHECKIN_SITES.Huan,
      EXECUTION,
      TEMP_WINDOW_REQUEST_SOURCES.Background,
    )

    await vi.waitFor(() => {
      expect(createTabMock).toHaveBeenCalledTimes(1)
    })
    expect(maxActiveTabs).toBe(1)

    firstGate.reject(new Error("tab message failed"))

    await expect(firstRun).resolves.toEqual({
      site: PERSONAL_CHECKIN_SITES.FortyTwo,
      outcome: "uncertain",
    })

    await vi.waitFor(() => {
      expect(createTabMock).toHaveBeenCalledTimes(2)
    })
    expect(maxActiveTabs).toBe(1)

    secondGate.resolve({
      success: true,
      result: {
        site: PERSONAL_CHECKIN_SITES.Huan,
        outcome: "success",
      },
    })

    await expect(secondRun).resolves.toEqual({
      site: PERSONAL_CHECKIN_SITES.Huan,
      outcome: "success",
    })
    expect(removeTabMock).toHaveBeenCalledTimes(2)
    expect(
      sendTabMessageWithRetryMock.mock.calls.filter(
        ([, message]) =>
          message.action === RuntimeActionIds.ContentRunPersonalSiteCheckin,
      ),
    ).toHaveLength(2)
  })

  it("restores a signed-out Huan check-in once through native OAuth and then reruns the check-in", async () => {
    recoverCheckinBrowserLoginMock.mockResolvedValue(true)
    let restored = false
    let checkinCalls = 0
    createTabMock.mockResolvedValue({ id: 201 })
    getTabMock.mockResolvedValue({
      id: 201,
      status: "complete",
      url: "https://ai.huan666.de/profile",
    })
    sendTabMessageWithRetryMock.mockImplementation(async (_tabId, message) => {
      const request = message as { action?: string }
      if (request.action === RuntimeActionIds.ContentPersonalSiteCheckinReady)
        return { ready: true }
      if (request.action === RuntimeActionIds.ContentRunPersonalSiteCheckin) {
        checkinCalls += 1
        return {
          success: true,
          result: restored
            ? { site: PERSONAL_CHECKIN_SITES.Huan, outcome: "success" }
            : {
                site: PERSONAL_CHECKIN_SITES.Huan,
                outcome: "authentication_required",
              },
        }
      }
      return undefined
    })
    reloadTabMock.mockImplementation(async () => {
      restored = true
    })

    await expect(
      runOneSite(
        PERSONAL_CHECKIN_SITES.Huan,
        EXECUTION,
        TEMP_WINDOW_REQUEST_SOURCES.Background,
        "17004",
      ),
    ).resolves.toEqual({
      site: PERSONAL_CHECKIN_SITES.Huan,
      outcome: "success",
    })
    expect(recoverCheckinBrowserLoginMock).toHaveBeenCalledExactlyOnceWith({
      purpose: "huan",
      expectedUserId: "17004",
    })
    expect(reloadTabMock).toHaveBeenCalledOnce()
    expect(checkinCalls).toBe(2)
  })

  it("does not log in Huan when the already signed-in page completes normally", async () => {
    recoverCheckinBrowserLoginMock.mockResolvedValue(true)
    createTabMock.mockResolvedValue({ id: 202 })
    getTabMock.mockResolvedValue({
      id: 202,
      status: "complete",
      url: "https://ai.huan666.de/profile",
    })
    sendTabMessageWithRetryMock.mockImplementation(async (_tabId, message) => {
      const request = message as { action?: string }
      if (request.action === RuntimeActionIds.ContentPersonalSiteCheckinReady)
        return { ready: true }
      if (request.action === RuntimeActionIds.ContentRunPersonalSiteCheckin)
        return {
          success: true,
          result: {
            site: PERSONAL_CHECKIN_SITES.Huan,
            outcome: "already_checked",
          },
        }
      return undefined
    })

    await expect(
      runOneSite(
        PERSONAL_CHECKIN_SITES.Huan,
        EXECUTION,
        TEMP_WINDOW_REQUEST_SOURCES.Background,
        "17004",
      ),
    ).resolves.toEqual({
      site: PERSONAL_CHECKIN_SITES.Huan,
      outcome: "already_checked",
    })
    expect(recoverCheckinBrowserLoginMock).not.toHaveBeenCalled()
    expect(reloadTabMock).not.toHaveBeenCalled()
  })
})
