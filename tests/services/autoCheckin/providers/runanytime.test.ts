import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { readAccountBrowserIdentityFromTab } from "~/services/accountBrowserSession/identityReader"
import type { AutoCheckinProviderContext } from "~/services/checkin/autoCheckin/providers/contracts"
import {
  pollNewApiBrowserCheckInStatus,
  prepareNewApiBrowserPage,
  resolveNewApiBrowserSession,
} from "~/services/checkin/autoCheckin/providers/newApiBrowserSession"
import {
  checkInRunanytime,
  prepareRunanytimeExecution,
  readRunanytimeExecutionStatus,
} from "~/services/checkin/autoCheckin/providers/runanytime"
import { restorePersonalBrowserLogin } from "~/services/checkin/personalGroup/browserLogin"
import { executeMainWorldFunction } from "~/utils/browser/scripting"
import { getAllTabs, getTab, reloadTab } from "~/utils/browser/tabs"
import { buildSiteAccount } from "~~/tests/test-utils/factories"

vi.mock("~/services/accountBrowserSession/identityReader", () => ({
  readAccountBrowserIdentityFromTab: vi.fn(),
}))
vi.mock(
  "~/services/checkin/autoCheckin/providers/newApiBrowserSession",
  () => ({
    prepareNewApiBrowserPage: vi.fn(),
    pollNewApiBrowserCheckInStatus: vi.fn(),
    resolveNewApiBrowserSession: vi.fn(),
  }),
)
vi.mock("~/services/checkin/personalGroup/browserLogin", () => ({
  restorePersonalBrowserLogin: vi.fn(),
}))
vi.mock("~/utils/browser/scripting", () => ({
  executeMainWorldFunction: vi.fn(),
}))
vi.mock("~/utils/browser/tabs", () => ({
  getAllTabs: vi.fn(),
  getTab: vi.fn(),
  reloadTab: vi.fn(),
}))

const account = buildSiteAccount({
  site_url: "https://runanytime.hxi.me",
  account_info: {
    id: "14395",
    access_token: "saved-test-token",
    username: "Example",
    quota: 0,
    today_prompt_tokens: 0,
    today_completion_tokens: 0,
    today_quota_consumption: 0,
    today_requests_count: 0,
    today_income: 0,
  },
})
const release = vi.fn()
const readStatus = vi.fn()
const session = {
  fetchOptions: {
    credentials: "include" as const,
    headers: { Authorization: "Bearer temporary-test-session" },
  },
  readStatus,
}
const tab = {
  id: 1,
  incognito: false,
  url: `${account.site_url}/console/personal`,
  status: "complete",
} as browser.tabs.Tab
const context = () =>
  ({
    mutationLifecycle: { dispatched: false, responseReceived: false },
  }) as AutoCheckinProviderContext

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(getAllTabs).mockResolvedValue([tab])
  vi.mocked(getTab).mockResolvedValue(tab)
  vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue("14395")
  vi.mocked(resolveNewApiBrowserSession).mockResolvedValue(session)
  vi.mocked(prepareNewApiBrowserPage).mockResolvedValue({ release })
  vi.mocked(executeMainWorldFunction).mockResolvedValue(true)
  vi.mocked(pollNewApiBrowserCheckInStatus).mockImplementation(
    async (read) => (await read())?.checkedInToday === true,
  )
  readStatus.mockResolvedValue({ checkedInToday: false, enabled: true })
})
afterEach(() => vi.unstubAllGlobals())

describe("runanytime browser check-in", () => {
  it("holds the prepared native session without rewriting saved credentials", async () => {
    const before = structuredClone(account)
    await expect(prepareRunanytimeExecution(account)).resolves.toEqual({
      release,
    })
    expect(account).toEqual(before)
    expect(reloadTab).not.toHaveBeenCalled()
  })

  it("lets the native route guard recover a stale browser login once", async () => {
    vi.mocked(resolveNewApiBrowserSession)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(session)
    await expect(prepareRunanytimeExecution(account)).resolves.toEqual({
      release,
    })
    expect(reloadTab).toHaveBeenCalledExactlyOnceWith(tab.id)
    expect(restorePersonalBrowserLogin).toHaveBeenCalledExactlyOnceWith(
      tab.id,
      tab.url,
    )
  })

  it("stops on a different browser account before refreshing or claiming", async () => {
    vi.mocked(readAccountBrowserIdentityFromTab).mockResolvedValue(
      "another-user",
    )
    await expect(prepareRunanytimeExecution(account)).rejects.toMatchObject({
      statusCode: 401,
    })
    expect(resolveNewApiBrowserSession).not.toHaveBeenCalled()
    expect(reloadTab).not.toHaveBeenCalled()
    expect(executeMainWorldFunction).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it("stops when reauthentication still provides no matching server session", async () => {
    vi.mocked(resolveNewApiBrowserSession).mockResolvedValue(null)
    await expect(prepareRunanytimeExecution(account)).rejects.toMatchObject({
      statusCode: 401,
    })
    expect(executeMainWorldFunction).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it("uses only the transient verified session for one claim and confirms it by GET", async () => {
    readStatus
      .mockResolvedValueOnce({ checkedInToday: false, enabled: true })
      .mockResolvedValueOnce({ checkedInToday: true, enabled: true })
    const execution = context()
    await expect(checkInRunanytime(account, execution)).resolves.toMatchObject({
      status: "success",
    })
    expect(execution.mutationLifecycle!.dispatched).toBe(true)
    expect(executeMainWorldFunction).toHaveBeenCalledExactlyOnceWith(
      tab.id,
      expect.any(Function),
      ["14395"],
    )
    expect(readStatus).toHaveBeenCalledTimes(2)
  })

  it("reconciles a lost claim acknowledgement without replaying the POST", async () => {
    vi.mocked(executeMainWorldFunction).mockResolvedValue(null)
    await expect(checkInRunanytime(account, context())).resolves.toMatchObject({
      status: "uncertain",
      reasonCode: "checkin_unconfirmed",
    })
    expect(executeMainWorldFunction).toHaveBeenCalledTimes(1)
  })

  it("stops if the native page changes accounts after the server status read", async () => {
    const click = vi.fn()
    vi.stubGlobal("location", {
      origin: account.site_url,
      pathname: "/console/personal",
    })
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ id: "14395" }),
    })
    vi.stubGlobal("document", {
      querySelectorAll: () => [
        {
          textContent: "立即签到",
          disabled: false,
          getClientRects: () => [{}],
          click,
        },
      ],
    })
    readStatus.mockImplementationOnce(async () => {
      vi.stubGlobal("localStorage", {
        getItem: () => JSON.stringify({ id: "another-user" }),
      })
      return { checkedInToday: false, enabled: true }
    })
    vi.mocked(executeMainWorldFunction).mockImplementationOnce(
      async (_tabId, fn, args = []) => fn(...args),
    )
    const execution = context()

    await expect(checkInRunanytime(account, execution)).resolves.toMatchObject({
      status: "failed",
    })
    expect(click).not.toHaveBeenCalled()
    expect(execution.mutationLifecycle!.dispatched).toBe(false)
    expect(pollNewApiBrowserCheckInStatus).not.toHaveBeenCalled()
  })

  it("keeps already-checked accounts free of another claim", async () => {
    readStatus.mockResolvedValue({ checkedInToday: true, enabled: true })
    const execution = context()
    await expect(checkInRunanytime(account, execution)).resolves.toMatchObject({
      status: "already_checked",
    })
    expect(execution.mutationLifecycle!.dispatched).toBe(false)
    expect(executeMainWorldFunction).not.toHaveBeenCalled()
  })

  it("does not substitute a saved credential for a missing live status session", async () => {
    vi.mocked(resolveNewApiBrowserSession).mockResolvedValue(null)
    await expect(readRunanytimeExecutionStatus(account)).rejects.toMatchObject({
      statusCode: 401,
    })
  })
})
