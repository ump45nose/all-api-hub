// Install shared mocks before loading scheduler dependencies.
import "~~/tests/services/autoCheckin/schedulerTestHarness"

import { beforeEach, describe, expect, it, vi } from "vitest"

import { SITE_TYPES } from "~/constants/siteType"
import { prepareAutomaticCheckIn } from "~/services/checkin/autoCheckin/discovery/automaticDiscovery"
import { accountCheckinRunWorkflow } from "~/services/checkin/autoCheckin/execution/runAccountWorkflow"
import { autoCheckinScheduler } from "~/services/checkin/autoCheckin/scheduling/schedulerCore"
import { DEFAULT_PREFERENCES } from "~/services/preferences/preferencesDefaults"
import {
  claimCenterCheckin,
  prepareCenterCheckinRun,
  recordCenterCheckinResult,
} from "~/services/resourceCenter/checkinHooks"
import {
  AUTO_CHECKIN_RUN_TYPE,
  type CheckinAccountResult,
} from "~/types/autoCheckin"
import { TEMP_WINDOW_REQUEST_SOURCES } from "~/types/tempWindowFetch"
import {
  mockedAccountStorage,
  mockedBrowserApi,
  mockedMethods,
  mockedUserPreferences,
  resolveProviderForTest,
  RETRY_EXECUTION,
  retryAccountForTest,
  runCheckinsForTest,
  runnableCheckIn,
  schedulerTestState,
  siteTypeObservationMocks,
} from "~~/tests/services/autoCheckin/schedulerTestHarness"

vi.mock("~/services/resourceCenter/checkinHooks", () => ({
  claimCenterCheckin: vi.fn(),
  prepareCenterCheckinRun: vi.fn(),
  recordCenterCheckinResult: vi.fn(),
}))

const claim = vi.mocked(claimCenterCheckin)
const prepare = vi.mocked(prepareCenterCheckinRun)
const record = vi.mocked(recordCenterCheckinResult)

const buildAccount = (id: string): any => ({
  id,
  disabled: false,
  site_name: id,
  site_type: SITE_TYPES.VELOERA,
  account_info: { username: id },
  checkIn: runnableCheckIn(),
})

const claimedOptions = () => claim.mock.calls.map(([, , options]) => options)

describe("resource center check-in wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockedBrowserApi.hasAlarmsAPI.mockReturnValue(true)
    claim.mockResolvedValue(undefined)
    prepare.mockResolvedValue(new Set())
    record.mockResolvedValue(undefined)
    resolveProviderForTest.mockReturnValue({
      getReadiness: vi.fn(() => ({ ready: true })),
      checkIn: vi.fn(async () => ({ status: "success" })),
    })
  })

  it("claims before execution and records before the site-type observation", async () => {
    const account = buildAccount("runnable")
    const options = { runKind: "retry" as const }

    const { result } = await accountCheckinRunWorkflow.runAccountCheckin(
      account,
      "Runnable",
      TEMP_WINDOW_REQUEST_SOURCES.Background,
      RETRY_EXECUTION,
      options,
    )

    expect(result.status).toBe("success")
    expect(claim).toHaveBeenCalledWith(account, "Runnable", options)
    expect(record).toHaveBeenCalledWith(account, result, options)
    const executed =
      mockedMethods.executeSelectedCheckIn.mock.invocationCallOrder[0]!
    expect(claim.mock.invocationCallOrder[0]).toBeLessThan(executed)
    expect(executed).toBeLessThan(record.mock.invocationCallOrder[0]!)
    expect(record.mock.invocationCallOrder[0]).toBeLessThan(
      siteTypeObservationMocks.recordSiteTypeObservationForResult.mock
        .invocationCallOrder[0]!,
    )
  })

  it("returns the center skip without executing, recording, or observing", async () => {
    const skipped: CheckinAccountResult = {
      accountId: "held",
      accountName: "Held",
      status: "skipped",
      reasonCode: "center_archived",
      messageKey: "autoCheckin:skipReasons.center_archived",
      timestamp: 1,
    }
    claim.mockResolvedValueOnce(skipped)

    await expect(
      accountCheckinRunWorkflow.runAccountCheckin(
        buildAccount("held"),
        "Held",
        TEMP_WINDOW_REQUEST_SOURCES.Background,
        RETRY_EXECUTION,
        { runKind: "retry" },
      ),
    ).resolves.toEqual({ result: skipped })
    expect(mockedMethods.executeSelectedCheckIn).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()
    expect(
      siteTypeObservationMocks.recordSiteTypeObservationForResult,
    ).not.toHaveBeenCalled()
  })

  it("keeps center-held accounts out of daily discovery and execution", async () => {
    mockedAccountStorage.getAllAccounts.mockResolvedValue([
      buildAccount("held"),
      buildAccount("runnable"),
    ])
    prepare.mockResolvedValue(new Set(["held"]))

    await runCheckinsForTest({ runType: AUTO_CHECKIN_RUN_TYPE.DAILY })

    expect(prepare).toHaveBeenCalledWith(AUTO_CHECKIN_RUN_TYPE.DAILY)
    expect(vi.mocked(prepareAutomaticCheckIn)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(prepareAutomaticCheckIn)).toHaveBeenCalledWith(
      expect.objectContaining({
        account: expect.objectContaining({ id: "runnable" }),
      }),
    )
    expect(schedulerTestState.storedStatus.perAccount.held).toMatchObject({
      status: "skipped",
      reasonCode: "center_archived",
      messageKey: "autoCheckin:skipReasons.center_archived",
    })
    expect(claim).toHaveBeenCalledTimes(1)
    expect(claim.mock.calls[0]![0]).toMatchObject({ id: "runnable" })
    expect(claimedOptions()).toEqual([
      expect.objectContaining({ runKind: AUTO_CHECKIN_RUN_TYPE.DAILY }),
    ])
  })

  it("passes the manual run kind through batch execution", async () => {
    mockedAccountStorage.getAllAccounts.mockResolvedValue([
      buildAccount("runnable"),
    ])

    await runCheckinsForTest({ runType: AUTO_CHECKIN_RUN_TYPE.MANUAL })

    expect(prepare).toHaveBeenCalledWith(AUTO_CHECKIN_RUN_TYPE.MANUAL)
    expect(claimedOptions()).toEqual([
      expect.objectContaining({ runKind: AUTO_CHECKIN_RUN_TYPE.MANUAL }),
    ])
  })

  it("reports a current provider confirmation without executing another check-in", async () => {
    const account = buildAccount("checked")
    const method =
      account.checkIn.methodKnowledge.methods[
        account.checkIn.selection.methodId
      ]
    method.status = {
      outcome: "known",
      today: "checked",
      evidence: { source: "probe", observedAt: Date.now() },
    }
    mockedAccountStorage.getAllAccounts.mockResolvedValue([account])

    await runCheckinsForTest({
      runType: AUTO_CHECKIN_RUN_TYPE.MANUAL,
      targetAccountIds: [account.id],
    })

    expect(mockedMethods.executeSelectedCheckIn).not.toHaveBeenCalled()
    expect(record).toHaveBeenCalledExactlyOnceWith(
      account,
      expect.objectContaining({ reasonCode: "already_checked_today" }),
      { runKind: AUTO_CHECKIN_RUN_TYPE.MANUAL },
    )
  })

  it("marks retry runs and leaves single-account retries without a run kind", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2024, 0, 1, 9, 30, 0))
    mockedUserPreferences.getPreferences.mockResolvedValue({
      autoCheckin: {
        ...DEFAULT_PREFERENCES.autoCheckin!,
        globalEnabled: true,
        notifyUiOnCompletion: false,
        retryStrategy: {
          enabled: true,
          intervalMinutes: 30,
          maxAttemptsPerDay: 3,
        },
      },
    })
    const retried = buildAccount("retried")
    mockedAccountStorage.getAllAccounts.mockResolvedValue([retried])
    mockedAccountStorage.getAccountById.mockResolvedValue(retried)
    schedulerTestState.storedStatus = {
      lastDailyRunDay: "2024-01-01",
      retryState: {
        day: "2024-01-01",
        pendingAccountIds: ["retried"],
        attemptsByAccount: { retried: 1 },
      },
      perAccount: {},
    }

    await (autoCheckinScheduler as any).runRetryCheckins(
      TEMP_WINDOW_REQUEST_SOURCES.Background,
      RETRY_EXECUTION,
    )
    await retryAccountForTest("retried")

    expect(claimedOptions()).toEqual([
      expect.objectContaining({ runKind: "retry" }),
      expect.not.objectContaining({ runKind: expect.anything() }),
    ])
    expect(record.mock.calls.map(([, , options]) => options)).toEqual(
      claimedOptions(),
    )
  })
})
