import "~~/tests/services/autoCheckin/schedulerTestHarness"

import { describe, expect, it, vi } from "vitest"

import { AUTO_CHECKIN_METHOD_IDS } from "~/constants/checkIn"
import { SITE_TYPES } from "~/constants/siteType"
import { queueCheckin } from "~/services/resourceCenter/outbox"
import { AUTO_CHECKIN_RUN_TYPE } from "~/types/autoCheckin"
import {
  mockedAccountStorage,
  mockedMethods,
  resolveProviderForTest,
  runCheckinsForTest,
  schedulerTestState,
} from "~~/tests/services/autoCheckin/schedulerTestHarness"
import {
  buildCheckInConfig,
  buildSiteAccount,
} from "~~/tests/test-utils/factories"

vi.mock("~/services/resourceCenter/outbox", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("~/services/resourceCenter/outbox")
  >()),
  queueCheckin: vi.fn(),
}))

describe("one-account check-in after user reauthentication", () => {
  it.each([
    {
      siteUrl: "https://image.oaichat.cc",
      siteType: SITE_TYPES.UNKNOWN,
      methodId: AUTO_CHECKIN_METHOD_IDS.ImagePlaygroundBrowserCheckIn,
    },
    {
      siteUrl: "https://runanytime.hxi.me",
      siteType: SITE_TYPES.NEW_API,
      methodId: AUTO_CHECKIN_METHOD_IDS.NewApiDailyCheckIn,
    },
  ])(
    "replaces the previous login failure and queues the new result for $siteUrl",
    async ({ siteUrl, siteType, methodId }) => {
      const target = buildSiteAccount({
        id: "target",
        site_url: siteUrl,
        site_type: siteType,
        checkIn: buildCheckInConfig({
          automaticExecutionEnabled: true,
          selection: { mode: "manual", methodId },
          methodKnowledge: {
            methods: {
              [methodId]: {
                detection: {
                  outcome: "matched",
                  evidence: { source: "compatibility_registration" },
                },
              },
            },
          },
        }),
      })
      const other = buildSiteAccount({ id: "other" })
      const otherResult = {
        accountId: other.id,
        accountName: other.site_name,
        status: "success",
        timestamp: Date.now() - 1_000,
      }
      schedulerTestState.storedStatus = {
        perAccount: {
          [target.id]: {
            accountId: target.id,
            accountName: target.site_name,
            status: "skipped",
            reasonCode: "authentication_required",
            timestamp: Date.now() - 2_000,
          },
          [other.id]: otherResult,
        },
      }
      mockedAccountStorage.getAllAccounts.mockResolvedValue([target, other])
      resolveProviderForTest.mockReturnValue({
        getReadiness: () => ({ ready: true }),
      })
      // The site has already been signed in by the user. Its provider now
      // reports the observed result for the configured account.
      mockedMethods.executeSelectedCheckIn.mockResolvedValueOnce({
        kind: "executed",
        methodId,
        result: { status: "success" },
      })
      vi.mocked(queueCheckin).mockClear()

      await runCheckinsForTest({
        runType: AUTO_CHECKIN_RUN_TYPE.MANUAL,
        targetAccountIds: [target.id],
      })

      const result = schedulerTestState.storedStatus.perAccount[target.id]
      expect(result).toMatchObject({ status: "success", methodId })
      expect(result.reasonCode).toBeUndefined()
      expect(schedulerTestState.storedStatus.perAccount[other.id]).toEqual(
        otherResult,
      )
      expect(mockedMethods.executeSelectedCheckIn).toHaveBeenCalledTimes(1)
      expect(queueCheckin).toHaveBeenCalledExactlyOnceWith(
        target,
        expect.objectContaining({ status: "success", accountId: target.id }),
        "手动执行",
      )
    },
  )
})
