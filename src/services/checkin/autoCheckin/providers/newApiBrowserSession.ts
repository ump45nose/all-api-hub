import { RuntimeActionIds } from "~/constants/runtimeActions"
import { readAccountBrowserIdentityFromTab } from "~/services/accountBrowserSession/identityReader"
import { normalizeAccountIdentity } from "~/services/accounts/identity/accountIdentity"
import {
  NEW_API_DASHBOARD_TRANSIENT_AUTH_KIND,
  type ContentSessionExtractionResult,
} from "~/services/accountSiteOnboarding/contracts"
import { normalizeContentSessionTransientAuth } from "~/services/accountSiteOnboarding/transientAuth"
import type { NewApiCheckInStatus } from "~/services/apiService/newApiFamily/checkInDto"
import { resolveCheckInEndpoint } from "~/services/checkin/autoCheckin/providers/newApiProtocol"
import { restorePersonalBrowserLogin } from "~/services/checkin/personalGroup/browserLogin"
import { getTrustedTaskTabId } from "~/services/protectionBypass/trustedTaskTabs"
import type { SiteAccount } from "~/types"
import { normalizeRequestInitForMessage } from "~/utils/browser/requestInitMessage"
import {
  isMessageReceiverUnavailableError,
  sendTabMessageWithRetry,
} from "~/utils/browser/runtimeMessages"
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
import { formatLocalMonthKey } from "~/utils/core/dayKey"
import { createLogger } from "~/utils/core/logger"

const logger = createLogger("NewApiBrowserSession")
/** Emit only fixed stage codes and the origin, never session/account payloads. */
function trace(pageUrl: string, stage: string, code: string) {
  try {
    logger.info("Browser check-in execution stage", {
      origin: new URL(pageUrl).origin,
      stage,
      code,
    })
  } catch {
    // Diagnostics must not change session resolution, even for invalid URLs.
  }
}

/** Keep a created tab if either its current or pending navigation leaves the login flow. */
export function canCloseCreatedCheckInTab(
  tab: { url?: string; pendingUrl?: string },
  expectedOrigin: string,
): boolean {
  return [tab.url, tab.pendingUrl].every((url) => {
    if (!url || url === "about:blank") return true
    try {
      const current = new URL(url)
      return (
        current.protocol === "https:" &&
        (current.origin === expectedOrigin ||
          current.origin === "https://connect.linux.do")
      )
    } catch {
      return false
    }
  })
}

/** Preserve the redirect result after the owned tab has been released. */
export class CheckInPageRedirectError extends Error {
  constructor(readonly signedOut: boolean) {
    super("checkin_page_redirected")
  }
}

/** Prepare a regular-profile page without taking ownership of existing tabs. */
export async function prepareNewApiBrowserPage(
  pageUrl: string,
  options?: { forceNew?: boolean },
) {
  const expected = new URL(pageUrl)
  if (expected.protocol !== "https:") throw new Error("invalid_checkin_page")
  const matches = (url?: string) => {
    try {
      const actual = new URL(url ?? "")
      return (
        actual.origin === expected.origin &&
        actual.pathname === expected.pathname
      )
    } catch {
      return false
    }
  }
  const tabs = await getAllTabs()
  // lOXO can have stale signed-out tabs from earlier runs. Its check-in must
  // observe a fresh response after OAuth restore, not reuse an old login page.
  const existing = options?.forceNew
    ? undefined
    : tabs.find(
        (tab) => tab.id != null && tab.incognito !== true && matches(tab.url),
      )
  if (existing?.id != null) {
    await restorePersonalBrowserLogin(existing.id, pageUrl)
    return { release: async () => {} }
  }
  const windows = await getAllWindows()
  const window = windows
    .filter(
      (item) =>
        !item.incognito && (item.type == null || item.type === "normal"),
    )
    .sort((a, b) => Number(b.focused) - Number(a.focused))[0]
  if (window?.id == null) throw new Error("regular_window_unavailable")
  const tab = await createTab(pageUrl, false, { windowId: window.id })
  if (tab?.id == null) throw new Error("checkin_page_creation_failed")
  const tabId = tab.id
  const release = async () => {
    const current = await getTab(tabId).catch(() => null)
    if (current && canCloseCreatedCheckInTab(current, expected.origin)) {
      await removeTab(tabId)
    }
  }
  try {
    trace(pageUrl, "page_prepare", "page_created")
    let deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      const current = await getTab(tabId)
      if (current.status === "complete" && matches(current.url)) {
        await restorePersonalBrowserLogin(tabId, pageUrl)
        const ready = await sendTabMessageWithRetry<{ ready?: boolean }>(
          tabId,
          { action: RuntimeActionIds.ContentPersonalSiteCheckinReady },
          { maxAttempts: 5, delayMs: 100, frameId: 0 },
        )
        if (ready?.ready !== true) throw new Error("checkin_content_not_ready")
        return { release }
      }
      if (
        current.status === "complete" &&
        current.url &&
        current.url !== "about:blank" &&
        !matches(current.url)
      ) {
        if (await restorePersonalBrowserLogin(tabId, pageUrl)) {
          deadline = Date.now() + 10_000
          continue
        }
        // Preserve the exact signed-out redirect before release closes the created tab.
        const destination = new URL(current.url)
        throw new CheckInPageRedirectError(
          destination.origin === expected.origin &&
            destination.pathname === "/login",
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    throw new Error("checkin_page_load_timeout")
  } catch (error) {
    await release().catch(() => {})
    throw error
  }
}

/**
 * Recover an extension reload before any page action. Only a missing content
 * receiver permits navigation; authentication errors do not reload the page.
 */
async function extractSession(params: {
  tabId: number
  pageUrl: string
  account: SiteAccount
}) {
  const extract = () =>
    sendTabMessageWithRetry<{
      success?: boolean
      data?: ContentSessionExtractionResult
    }>(
      params.tabId,
      {
        action: RuntimeActionIds.ContentGetUserFromLocalStorage,
        url: params.pageUrl,
        expectedOrigin: new URL(params.pageUrl).origin,
        siteType: params.account.site_type,
        allowSessionProbe: true,
      },
      { maxAttempts: 1, frameId: 0 },
    )
  try {
    return await extract()
  } catch (error) {
    if (!isMessageReceiverUnavailableError(error)) throw error
    await reloadTab(params.tabId)
    const expected = new URL(params.pageUrl)
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const tab = await getTab(params.tabId)
      const url = new URL(tab.url ?? "")
      if (url.origin !== expected.origin || url.pathname !== expected.pathname)
        return null
      if (tab.status === "complete") return await extract()
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    return null
  }
}

/**
 * Explicit check-in session access. Dashboard Bearers remain invocation-local;
 * account access_token continues to contain only the user's saved credential.
 */
export async function resolveNewApiBrowserSession(params: {
  tabId: number
  pageUrl: string
  account: SiteAccount
  expectedUserId: string
}) {
  try {
    trace(params.pageUrl, "session_extract", "started")
    let extraction = await extractSession(params)
    if (
      !extraction?.success &&
      new URL(params.pageUrl).origin === "https://dash.free-ai.de5.net"
    ) {
      // A long-lived profile can outlive its cookie. Reload once before any
      // claim so the site's route guard can expose its native sign-in flow.
      await reloadTab(params.tabId)
      const deadline = Date.now() + 10_000
      while (
        Date.now() < deadline &&
        (await getTab(params.tabId)).status !== "complete"
      ) {
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      if (await restorePersonalBrowserLogin(params.tabId, params.pageUrl)) {
        extraction = await extractSession(params)
      }
    }
    if (!extraction?.success || !extraction.data) {
      trace(params.pageUrl, "session_extract", "session_unavailable")
      return null
    }

    const auth = normalizeContentSessionTransientAuth(
      extraction.data.transientAuth,
      {
        baseUrl: params.pageUrl,
        siteType: params.account.site_type,
        siteTypeHint: extraction.data.siteTypeHint,
        allowSessionProbe: true,
      },
    )
    if (
      auth?.kind !== NEW_API_DASHBOARD_TRANSIENT_AUTH_KIND ||
      auth.expiresAt <= Date.now() / 1000 ||
      normalizeAccountIdentity(extraction.data.userId) !== params.expectedUserId
    ) {
      trace(params.pageUrl, "session_extract", "auth_or_identity_invalid")
      return null
    }

    const origin = new URL(params.pageUrl).origin
    const fetchOptions: RequestInit = {
      credentials: "include",
      headers: { Authorization: `Bearer ${auth.token}` },
    }
    const read = async <T>(path: string) => {
      const response = await sendTabMessageWithRetry<{
        success?: boolean
        data?: { success?: boolean; data?: T }
      }>(
        params.tabId,
        {
          action: RuntimeActionIds.ContentPerformTempWindowFetch,
          expectedOrigin: origin,
          fetchUrl: new URL(path, origin).toString(),
          fetchOptions: normalizeRequestInitForMessage({
            ...fetchOptions,
            method: "GET",
          }),
          responseType: "json",
        },
        { maxAttempts: 1, frameId: 0 },
      )
      return response?.success && response.data?.success === true
        ? response.data.data
        : undefined
    }

    // Never use extraction hints as account proof. Verify the live bearer on
    // this origin before triggering the page's check-in button.
    const self = await read<{ id?: unknown }>("/api/user/self")
    if (normalizeAccountIdentity(self?.id) !== params.expectedUserId) {
      trace(params.pageUrl, "identity", "live_identity_unconfirmed")
      return null
    }
    trace(params.pageUrl, "identity", "confirmed")
    return {
      fetchOptions,
      readStatus: async () => {
        const status = await read<NewApiCheckInStatus>(
          `${resolveCheckInEndpoint(params.account)}?month=${formatLocalMonthKey()}`,
        )
        if (typeof status?.stats?.checked_in_today !== "boolean") {
          trace(params.pageUrl, "status_read", "status_unavailable")
          return undefined
        }
        trace(
          params.pageUrl,
          "status_read",
          status.stats.checked_in_today ? "checked" : "not_checked",
        )
        return {
          checkedInToday: status.stats.checked_in_today,
          enabled: status.enabled !== false,
        }
      },
    }
  } catch {
    // Do not include content-side errors or auth payloads in durable output.
    trace(params.pageUrl, "session_extract", "session_exception")
    return null
  }
}

/**
 * Obtain authoritative status during an actual execution, before the module's
 * mutation gate. The same verified browser session is used by the provider.
 */
export async function readNewApiBrowserExecutionStatus(
  account: SiteAccount,
  pageUrl: string,
) {
  const expected = new URL(pageUrl)
  const expectedUserId = normalizeAccountIdentity(account.account_info?.id)
  if (!expectedUserId) {
    trace(pageUrl, "execution_gate", "saved_identity_missing")
    return undefined
  }
  const tabs = await getAllTabs()
  const matches = (candidate: browser.tabs.Tab) => {
    try {
      const url = new URL(candidate.url ?? "")
      return (
        candidate.id != null &&
        candidate.incognito !== true &&
        url.origin === expected.origin &&
        url.pathname === expected.pathname
      )
    } catch {
      return false
    }
  }
  // Prefer this execution's own attached task tab. A pre-existing signed-in
  // profile tab is only a fallback when no trusted task was created.
  const matching = tabs.filter(matches)
  const tab =
    matching.find(
      (candidate) =>
        candidate.id != null && getTrustedTaskTabId(candidate.id) != null,
    ) ?? matching[0]
  if (tab?.id == null) {
    trace(pageUrl, "execution_gate", "page_not_open")
    return undefined
  }
  const tabId = tab.id
  return await withFocusedTab(tab, tabs, async () => {
    const identity = await readAccountBrowserIdentityFromTab({
      tabId,
      baseUrl: pageUrl,
      siteType: account.site_type,
      candidateUserIds: [expectedUserId],
    })
    if (identity != null && identity !== expectedUserId) {
      trace(pageUrl, "execution_gate", "page_identity_mismatch")
      return undefined
    }
    const session = await resolveNewApiBrowserSession({
      tabId,
      pageUrl,
      account,
      expectedUserId,
    })
    return await session?.readStatus()
  })
}

/**
 * Run page work with the check-in tab focused, then return focus to the tab
 * and window the user had active, even when the work fails.
 */
export async function withFocusedTab<T>(
  tab: browser.tabs.Tab,
  tabs: browser.tabs.Tab[],
  run: () => Promise<T>,
): Promise<T> {
  const previousActiveTabId = tabs.find(
    (candidate) =>
      candidate.windowId === tab.windowId &&
      candidate.active &&
      candidate.id != null &&
      candidate.id !== tab.id,
  )?.id
  const previousFocusedWindowId = (await getAllWindows().catch(() => [])).find(
    (window) => window.focused && window.id !== tab.windowId,
  )?.id
  try {
    await focusTab(tab)
    return await run()
  } finally {
    if (previousActiveTabId != null)
      await updateTab(previousActiveTabId, { active: true }).catch(() => {})
    if (previousFocusedWindowId != null)
      await updateWindow(previousFocusedWindowId, { focused: true }).catch(
        () => {},
      )
  }
}

/** Wait for the site's asynchronous submission, without replaying a mutation. */
export async function pollNewApiBrowserCheckInStatus(
  readStatus: () => Promise<{ checkedInToday?: boolean } | undefined>,
): Promise<boolean> {
  const deadline = Date.now() + 8_000
  do {
    if ((await readStatus().catch(() => undefined))?.checkedInToday === true)
      return true
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) break
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(1_000, remainingMs)),
    )
  } while (Date.now() <= deadline)
  return false
}
