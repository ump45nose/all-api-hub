import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  claimCenterCheckin,
  prepareCenterCheckinRun,
  recordCenterCheckinResult,
} from "~/services/resourceCenter/checkinHooks"
import type { SiteAccount } from "~/types"
import {
  AUTO_CHECKIN_RUN_TYPE,
  type CheckinAccountResult,
} from "~/types/autoCheckin"

const outbox = vi.hoisted(() => ({
  centerArchivedCheckinIds: vi.fn(),
  claimCenterCheckinReview: vi.fn(),
  queueCheckin: vi.fn(),
  refreshCenterCheckinPolicy: vi.fn(),
}))
const logger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))

vi.mock("~/services/resourceCenter/outbox", () => outbox)
vi.mock("~/utils/core/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/utils/core/logger")>()),
  createLogger: () => logger,
}))

const account = { id: "a" } as SiteAccount
const buildResult = (): CheckinAccountResult => ({
  accountId: "a",
  accountName: "Main",
  status: "failed",
  timestamp: 1,
})

describe("resource center check-in hooks", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    outbox.centerArchivedCheckinIds.mockResolvedValue([])
    outbox.claimCenterCheckinReview.mockResolvedValue(true)
    outbox.queueCheckin.mockResolvedValue(undefined)
    outbox.refreshCenterCheckinPolicy.mockResolvedValue(undefined)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("refreshes center holds only before daily runs", async () => {
    outbox.centerArchivedCheckinIds.mockResolvedValue(["held"])

    await expect(
      prepareCenterCheckinRun(AUTO_CHECKIN_RUN_TYPE.MANUAL),
    ).resolves.toEqual(new Set())
    expect(outbox.refreshCenterCheckinPolicy).not.toHaveBeenCalled()
    expect(outbox.centerArchivedCheckinIds).not.toHaveBeenCalled()

    await expect(
      prepareCenterCheckinRun(AUTO_CHECKIN_RUN_TYPE.DAILY),
    ).resolves.toEqual(new Set(["held"]))
    expect(
      outbox.refreshCenterCheckinPolicy.mock.invocationCallOrder[0],
    ).toBeLessThan(outbox.centerArchivedCheckinIds.mock.invocationCallOrder[0]!)
  })

  it.each(["daily", "retry"] as const)(
    "skips an account the center still holds in %s runs",
    async (runKind) => {
      vi.spyOn(Date, "now").mockReturnValue(42)
      outbox.claimCenterCheckinReview.mockResolvedValue(false)

      await expect(
        claimCenterCheckin(account, "Main", { runKind }),
      ).resolves.toEqual({
        accountId: "a",
        accountName: "Main",
        status: "skipped",
        reasonCode: "center_archived",
        messageKey: "autoCheckin:skipReasons.center_archived",
        timestamp: 42,
      })
      expect(outbox.claimCenterCheckinReview).toHaveBeenCalledWith("a")
    },
  )

  it("lets an unheld account or a due review run", async () => {
    await expect(
      claimCenterCheckin(account, "Main", { runKind: "daily" }),
    ).resolves.toBeUndefined()
    expect(outbox.claimCenterCheckinReview).toHaveBeenCalledWith("a")
  })

  it.each(["manual", undefined] as const)(
    "does not claim a review for %s runs",
    async (runKind) => {
      outbox.claimCenterCheckinReview.mockResolvedValue(false)

      await expect(
        claimCenterCheckin(account, "Main", { runKind }),
      ).resolves.toBeUndefined()
      expect(outbox.claimCenterCheckinReview).not.toHaveBeenCalled()
    },
  )

  it("propagates a failed review claim", async () => {
    outbox.claimCenterCheckinReview.mockRejectedValue(new Error("lock failed"))

    await expect(
      claimCenterCheckin(account, "Main", { runKind: "retry" }),
    ).rejects.toThrow("lock failed")
  })

  it.each([
    ["daily", "自动签到"],
    ["manual", "手动执行"],
    ["retry", "自动重试"],
    [undefined, "快速签到"],
  ] as const)(
    "queues %s results with delivery method %s",
    async (runKind, method) => {
      const result = buildResult()

      await recordCenterCheckinResult(account, result, { runKind })

      expect(outbox.queueCheckin).toHaveBeenCalledWith(account, result, method)
      expect(result.deliveryWarning).toBeUndefined()
      expect(logger.warn).not.toHaveBeenCalled()
    },
  )

  it("marks the result and logs a sanitized warning when queueing fails", async () => {
    outbox.queueCheckin.mockRejectedValue(
      new Error(
        "write failed at https://fn.example/api/v1/ingest?key=url-secret token=text-secret",
      ),
    )
    const result = buildResult()

    await expect(
      recordCenterCheckinResult(account, result, {}),
    ).resolves.toBeUndefined()

    expect(result.deliveryWarning).toBe("resourceCenter.queueFailed")
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(
      "Resource center check-in queue write failed",
      { accountId: "a", error: expect.stringContaining("write failed") },
    )
    const logged = JSON.stringify(logger.warn.mock.calls[0])
    expect(logged).not.toContain("url-secret")
    expect(logged).not.toContain("text-secret")
  })
})
