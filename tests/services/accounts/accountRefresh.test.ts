import { beforeEach, describe, expect, it, vi } from "vitest"

import { ACCOUNT_BATCH_CONCURRENCY } from "~/services/accounts/accountBatch"
import { accountRefresh } from "~/services/accounts/accountStorage/accountRefresh"

const { getEnabledAccountsMock, getPreferencesMock, refreshStoredAccountMock } =
  vi.hoisted(() => ({
    getEnabledAccountsMock: vi.fn(),
    getPreferencesMock: vi.fn(),
    refreshStoredAccountMock: vi.fn(),
  }))

vi.mock("~/services/accounts/accountStorage/accountQueries", () => ({
  accountQueries: {
    getEnabledAccounts: getEnabledAccountsMock,
    getAllAccounts: vi.fn().mockResolvedValue([]),
  },
}))

vi.mock("~/services/preferences/userPreferences", () => ({
  userPreferences: {
    getPreferences: getPreferencesMock,
  },
}))

vi.mock("~/services/accounts/refresh/refreshStoredAccount", () => ({
  refreshStoredAccount: refreshStoredAccountMock,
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

describe("accounts/accountRefresh", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getPreferencesMock.mockResolvedValue({ showTodayCashflow: true })
  })

  it("bounds bulk account refresh concurrency and isolates individual failures", async () => {
    const accounts = Array.from(
      { length: ACCOUNT_BATCH_CONCURRENCY + 3 },
      (_, index) => ({
        id: `acc-${index}`,
        site_name: `Site ${index}`,
        disabled: false,
      }),
    )
    getEnabledAccountsMock.mockResolvedValue(accounts)

    const deferreds = accounts.map(() =>
      createDeferred<{
        refreshed: boolean
        account: { last_sync_time: number }
      } | null>(),
    )
    let active = 0
    let maxActive = 0
    let callIndex = 0

    refreshStoredAccountMock.mockImplementation(() => {
      const idx = callIndex++
      active += 1
      maxActive = Math.max(maxActive, active)
      return deferreds[idx]!.promise.finally(() => {
        active -= 1
      })
    })

    const refreshPromise = accountRefresh.refreshAllAccounts(true)

    await vi.waitFor(() => {
      expect(refreshStoredAccountMock).toHaveBeenCalledTimes(
        ACCOUNT_BATCH_CONCURRENCY,
      )
    })
    expect(maxActive).toBe(ACCOUNT_BATCH_CONCURRENCY)

    deferreds[0]!.resolve({ refreshed: true, account: { last_sync_time: 100 } })
    deferreds[1]!.reject(new Error("network failed"))
    deferreds[2]!.resolve(null)
    deferreds[3]!.resolve({
      refreshed: false,
      account: { last_sync_time: 200 },
    })

    await vi.waitFor(() => {
      expect(refreshStoredAccountMock).toHaveBeenCalledTimes(accounts.length)
    })
    expect(maxActive).toBe(ACCOUNT_BATCH_CONCURRENCY)

    deferreds[4]!.resolve({ refreshed: true, account: { last_sync_time: 300 } })
    deferreds[5]!.resolve({ refreshed: true, account: { last_sync_time: 250 } })
    deferreds[6]!.resolve({ refreshed: true, account: { last_sync_time: 150 } })

    for (const deferred of deferreds.slice(7))
      deferred.resolve({ refreshed: false, account: { last_sync_time: 0 } })
    await expect(refreshPromise).resolves.toEqual({
      success: accounts.length - 2,
      failed: 2,
      latestSyncTime: 300,
      refreshedCount: 4,
    })
  })
})
