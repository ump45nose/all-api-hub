import {
  centerArchivedCheckinIds,
  claimCenterCheckinReview,
  queueCheckin,
  refreshCenterCheckinPolicy,
} from "~/services/resourceCenter/outbox"
import type { SiteAccount } from "~/types"
import {
  AUTO_CHECKIN_RUN_TYPE,
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
  getAutoCheckinSkipReasonTranslationKey,
  type AutoCheckinRunKind,
  type AutoCheckinRunType,
  type CheckinAccountResult,
} from "~/types/autoCheckin"
import { getErrorMessage } from "~/utils/core/error"
import { createLogger } from "~/utils/core/logger"
import { sanitizeSensitiveErrorText } from "~/utils/core/sanitizeSensitiveErrorText"

const logger = createLogger("ResourceCenter")

interface CenterCheckinRun {
  deliveryMethod: string
  respectsArchive: boolean
}

const CENTER_CHECKIN_RUNS: Record<AutoCheckinRunKind, CenterCheckinRun> = {
  [AUTO_CHECKIN_RUN_TYPE.DAILY]: {
    deliveryMethod: "自动签到",
    respectsArchive: true,
  },
  [AUTO_CHECKIN_RUN_TYPE.MANUAL]: {
    deliveryMethod: "手动执行",
    respectsArchive: false,
  },
  retry: { deliveryMethod: "自动重试", respectsArchive: true },
}

const QUICK_CHECKIN_RUN: CenterCheckinRun = {
  deliveryMethod: "快速签到",
  respectsArchive: false,
}

const resolveCenterRun = (runKind?: AutoCheckinRunKind) =>
  runKind ? CENTER_CHECKIN_RUNS[runKind] : QUICK_CHECKIN_RUN

/** Refreshes center holds before a daily run; held accounts skip discovery and execution. */
export async function prepareCenterCheckinRun(
  runType: AutoCheckinRunType,
): Promise<ReadonlySet<string>> {
  if (runType !== AUTO_CHECKIN_RUN_TYPE.DAILY) return new Set()
  await refreshCenterCheckinPolicy()
  return new Set(await centerArchivedCheckinIds())
}

/** Reserves a due center review before dispatch; returns the skipped result while the center holds the account. */
export async function claimCenterCheckin(
  account: SiteAccount,
  accountName: string,
  options: { runKind?: AutoCheckinRunKind },
): Promise<CheckinAccountResult | undefined> {
  if (!resolveCenterRun(options.runKind).respectsArchive) return undefined
  if (await claimCenterCheckinReview(account.id)) return undefined
  return {
    accountId: account.id,
    accountName,
    status: CHECKIN_RESULT_STATUS.SKIPPED,
    reasonCode: AUTO_CHECKIN_SKIP_REASON.CENTER_ARCHIVED,
    messageKey: getAutoCheckinSkipReasonTranslationKey(
      AUTO_CHECKIN_SKIP_REASON.CENTER_ARCHIVED,
    ),
    timestamp: Date.now(),
  }
}

/** Queues the finished result; a failed queue write only marks it, so completion is unchanged. */
export async function recordCenterCheckinResult(
  account: SiteAccount,
  result: CheckinAccountResult,
  options: { runKind?: AutoCheckinRunKind },
): Promise<void> {
  try {
    await queueCheckin(
      account,
      result,
      resolveCenterRun(options.runKind).deliveryMethod,
    )
  } catch (error) {
    result.deliveryWarning = "resourceCenter.queueFailed"
    logger.warn("Resource center check-in queue write failed", {
      accountId: account.id,
      error: sanitizeSensitiveErrorText(getErrorMessage(error)),
    })
  }
}
