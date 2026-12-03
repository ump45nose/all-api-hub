import { readAccountBrowserIdentityFromTab } from "~/services/accountBrowserSession/identityReader"
import { ApiError } from "~/services/apiTransport/errors"
import type { AutoCheckinProviderContext } from "~/services/checkin/autoCheckin/providers/contracts"
import {
  pollNewApiBrowserCheckInStatus,
  prepareNewApiBrowserPage,
  resolveNewApiBrowserSession,
} from "~/services/checkin/autoCheckin/providers/newApiBrowserSession"
import type { AutoCheckinProviderOutcome } from "~/services/checkin/autoCheckin/providers/types"
import { restorePersonalBrowserLogin } from "~/services/checkin/personalGroup/browserLogin"
import type { SiteAccount } from "~/types"
import {
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
} from "~/types/autoCheckin"
import { executeMainWorldFunction } from "~/utils/browser/scripting"
import { getAllTabs, getTab, reloadTab } from "~/utils/browser/tabs"

const ORIGIN = "https://runanytime.hxi.me"
const PAGE = `${ORIGIN}/console/personal`

/** This deployment requires its current dashboard session for daily check-in. */
export function isRunanytimeAccount(account: SiteAccount) {
  try {
    return new URL(account.site_url).origin === ORIGIN
  } catch {
    return false
  }
}

/** Bind each operation to the configured account's live server session. */
async function currentSession(account: SiteAccount) {
  const tab = (await getAllTabs()).find((tab) => {
    try {
      const url = new URL(tab.url ?? "")
      return (
        tab.id != null &&
        !tab.incognito &&
        url.origin === ORIGIN &&
        url.pathname === "/console/personal"
      )
    } catch {
      return false
    }
  })
  if (tab?.id == null) throw new ApiError("Check-in page unavailable", 503)
  const expectedUserId = String(account.account_info.id)
  const identity = await readAccountBrowserIdentityFromTab({
    tabId: tab.id,
    baseUrl: PAGE,
    siteType: account.site_type,
    candidateUserIds: [expectedUserId],
  })
  if (identity != null && identity !== expectedUserId)
    throw new ApiError("Browser account identity mismatch", 401)
  const session = await resolveNewApiBrowserSession({
    tabId: tab.id,
    pageUrl: PAGE,
    account,
    expectedUserId,
  })
  return { tabId: tab.id, session }
}

/** Hold the native login page throughout status, claim and readback. */
export async function prepareRunanytimeExecution(account: SiteAccount) {
  const resource = await prepareNewApiBrowserPage(PAGE)
  try {
    let current = await currentSession(account)
    if (!current.session) {
      // Let the native route guard discard an expired in-memory login. The
      // login helper acts only on the site's visible Linux DO login control.
      await reloadTab(current.tabId)
      const deadline = Date.now() + 15_000
      while (
        Date.now() < deadline &&
        (await getTab(current.tabId)).status === "loading"
      )
        await new Promise((resolve) => setTimeout(resolve, 250))
      await restorePersonalBrowserLogin(current.tabId, PAGE)
      current = await currentSession(account)
    }
    if (!current.session) throw new ApiError("Browser login required", 401)
    return resource
  } catch (error) {
    await resource.release()
    throw error
  }
}

/** Read execution status using the browser's verified transient session. */
export async function readRunanytimeExecutionStatus(account: SiteAccount) {
  const { session } = await currentSession(account)
  if (!session) throw new ApiError("Browser login required", 401)
  return session.readStatus()
}

/** Let the native page handle its check-in proof, then verify the server result. */
export async function checkInRunanytime(
  account: SiteAccount,
  context: AutoCheckinProviderContext,
): Promise<AutoCheckinProviderOutcome> {
  const { tabId, session } = await currentSession(account)
  if (!session) throw new ApiError("Browser login required", 401)
  const before = await session.readStatus()
  if (before?.checkedInToday === true)
    return { status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED }
  if (before?.enabled === false)
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.METHOD_DISABLED,
    }
  if (before?.checkedInToday !== false)
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.STATUS_UNAVAILABLE,
    }
  if (context.mutationLifecycle) context.mutationLifecycle.dispatched = true
  const dispatched = await executeMainWorldFunction(
    tabId,
    (expectedUserId: string) => {
      if (
        location.origin !== "https://runanytime.hxi.me" ||
        location.pathname !== "/console/personal"
      )
        return false
      const user = JSON.parse(localStorage.getItem("user") || "null")
      if (String(user?.id ?? "") !== expectedUserId) return false
      const buttons = [
        ...document.querySelectorAll<HTMLButtonElement>("button"),
      ].filter(
        (button) =>
          button.textContent?.trim() === "立即签到" &&
          !button.disabled &&
          button.getClientRects().length > 0,
      )
      if (buttons.length !== 1) return false
      buttons[0]!.click()
      return true
    },
    [String(account.account_info.id)],
  )
  if (dispatched === false) {
    if (context.mutationLifecycle) context.mutationLifecycle.dispatched = false
    return {
      status: CHECKIN_RESULT_STATUS.FAILED,
      reasonCode: AUTO_CHECKIN_SKIP_REASON.STATUS_UNAVAILABLE,
    }
  }
  // An unavailable acknowledgement may already have clicked. Poll without
  // repeating the action, including when the site's own proof is still running.
  return (await pollNewApiBrowserCheckInStatus(session.readStatus))
    ? { status: CHECKIN_RESULT_STATUS.SUCCESS }
    : {
        status: CHECKIN_RESULT_STATUS.UNCERTAIN,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
      }
}
