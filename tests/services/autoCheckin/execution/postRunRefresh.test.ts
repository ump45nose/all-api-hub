// Install shared mocks before loading scheduler dependencies.
import "~~/tests/services/autoCheckin/schedulerTestHarness"

import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  ACCOUNT_CHECKIN_BATCH_CONCURRENCY,
  accountCheckinRunWorkflow,
} from "~/services/checkin/autoCheckin/execution/runAccountWorkflow"
import { usageHistoryScheduler } from "~/services/history/usageHistory/scheduler"
import { TEMP_WINDOW_REQUEST_SOURCES } from "~/types/tempWindowFetch"
import {
  createDeferred,
  mockedAccountStorage,
} from "~~/tests/services/autoCheckin/schedulerTestHarness"
import { type accountStorageTestSurface as accountStorage } from "~~/tests/test-utils/accountStorageTestSurface"
import { atIndex } from "~~/tests/test-utils/indexedAccess"

vi.mock("~/services/history/usageHistory/scheduler", () => ({
  usageHistoryScheduler: {
    runAfterRefreshSync: vi.fn(),
  },
}))

describe("execution/postRunRefresh", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  it("dispatches post-checkin refreshes concurrently with best-effort isolation", async () => {
    type ObservableRefreshResult = Pick<
      NonNullable<Awaited<ReturnType<typeof accountStorage.refreshAccount>>>,
      "refreshed"
    > | null
    const deferredRefreshes = Array.from({ length: 4 }, () =>
      createDeferred<ObservableRefreshResult>(),
    )
    let refreshIndex = 0
    mockedAccountStorage.refreshAccount.mockImplementation(
      () => atIndex(deferredRefreshes, refreshIndex++).promise,
    )

    const refreshPromise =
      accountCheckinRunWorkflow.refreshAccountsAfterSuccessfulCheckins({
        accountIds: ["a", "a", " ", "b", "c", "d"],
        force: false,
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
      })

    await vi.waitFor(() => {
      expect(mockedAccountStorage.refreshAccount).toHaveBeenCalledTimes(4)
    })

    expect(mockedAccountStorage.refreshAccount).toHaveBeenNthCalledWith(
      1,
      "a",
      false,
      {
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
      },
    )
    expect(mockedAccountStorage.refreshAccount).toHaveBeenNthCalledWith(
      2,
      "b",
      false,
      {
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
      },
    )
    expect(mockedAccountStorage.refreshAccount).toHaveBeenNthCalledWith(
      3,
      "c",
      false,
      {
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
      },
    )
    expect(mockedAccountStorage.refreshAccount).toHaveBeenNthCalledWith(
      4,
      "d",
      false,
      {
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Popup,
      },
    )

    atIndex(deferredRefreshes, 0).resolve({ refreshed: true })
    atIndex(deferredRefreshes, 1).resolve(null)
    atIndex(deferredRefreshes, 2).reject(new Error("refresh failed"))
    atIndex(deferredRefreshes, 3).resolve({ refreshed: false })

    await expect(refreshPromise).resolves.toBeUndefined()
    expect(usageHistoryScheduler.runAfterRefreshSync).not.toHaveBeenCalled()
  })

  it("defaults post-checkin refreshes to force=true when no force flag is provided", async () => {
    mockedAccountStorage.refreshAccount.mockResolvedValueOnce({
      refreshed: false,
    })

    await expect(
      accountCheckinRunWorkflow.refreshAccountsAfterSuccessfulCheckins({
        accountIds: ["account-1"],
      }),
    ).resolves.toBeUndefined()

    expect(mockedAccountStorage.refreshAccount).toHaveBeenCalledWith(
      "account-1",
      true,
    )
  })

  it("returns early when there are no valid accounts to refresh", async () => {
    await expect(
      accountCheckinRunWorkflow.refreshAccountsAfterSuccessfulCheckins({
        accountIds: ["", "   "],
      }),
    ).resolves.toBeUndefined()

    expect(mockedAccountStorage.refreshAccount).not.toHaveBeenCalled()
  })

  it("caps post-checkin refresh concurrency at the batch limit", async () => {
    const accountIds = Array.from(
      { length: ACCOUNT_CHECKIN_BATCH_CONCURRENCY + 2 },
      (_, index) => `post-${index}`,
    )
    const deferreds = accountIds.map(() =>
      createDeferred<{ refreshed: boolean } | null>(),
    )
    let active = 0
    let maxActive = 0
    let callIndex = 0
    mockedAccountStorage.refreshAccount.mockImplementation(() => {
      const idx = callIndex++
      active += 1
      maxActive = Math.max(maxActive, active)
      return atIndex(deferreds, idx).promise.finally(() => {
        active -= 1
      })
    })

    const refreshPromise =
      accountCheckinRunWorkflow.refreshAccountsAfterSuccessfulCheckins({
        accountIds,
        force: true,
      })

    await vi.waitFor(() => {
      expect(mockedAccountStorage.refreshAccount).toHaveBeenCalledTimes(
        ACCOUNT_CHECKIN_BATCH_CONCURRENCY,
      )
    })
    expect(maxActive).toBe(ACCOUNT_CHECKIN_BATCH_CONCURRENCY)

    atIndex(deferreds, 0).resolve({ refreshed: true })
    atIndex(deferreds, 1).resolve({ refreshed: true })

    await vi.waitFor(() => {
      expect(mockedAccountStorage.refreshAccount).toHaveBeenCalledTimes(
        accountIds.length,
      )
    })
    expect(maxActive).toBe(ACCOUNT_CHECKIN_BATCH_CONCURRENCY)

    for (let i = 2; i < deferreds.length; i++) {
      atIndex(deferreds, i).resolve({ refreshed: true })
    }

    await expect(refreshPromise).resolves.toBeUndefined()
  })
})
