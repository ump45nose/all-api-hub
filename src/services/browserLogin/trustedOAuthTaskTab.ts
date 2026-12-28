import { queryTabs } from "~/utils/browser/tabs"

/**
 * Local trusted-input tool. Its task tabs are independent of every tab the
 * user already has open; no global settings or permissions are changed here.
 */
const TRUSTED_BROWSER_ORIGIN = "http://127.0.0.1:18795"
const TRUSTED_TASK_TAB_TIMEOUT_MS = 8_000
const TASK_MARKER = "all_api_hub_oauth_task"

export type TrustedOAuthTaskTab = {
  /** Chrome's numeric id for the ordinary tab opened by the tool. */
  tabId: number
  /** Tool-side id used only for its own trusted verification click. */
  publicTabId: string
}

/**
 * Opens a fresh inactive OAuth task tab through the local trusted browser tool
 * and maps it to the Chrome tab used by the extension login lifecycle.
 * Only our newly created tab with this request's exact unique marker is used.
 * If mapping is unavailable/ambiguous, closes only the task tab it just created
 * and returns null so the caller can fall back to the normal interactive login.
 * No check-in claim is sent here and no navigation to any arbitrary site occurs.
 */
export async function openTrustedOAuthTaskTab(
  origin: string,
  loginPath: string,
  requestId: string,
): Promise<TrustedOAuthTaskTab | null> {
  if (!requestId.trim()) return null
  let loginUrl: URL
  try {
    loginUrl = new URL(loginPath, origin)
  } catch {
    return null
  }
  if (
    loginUrl.protocol !== "https:" ||
    loginUrl.origin !== origin ||
    loginUrl.username ||
    loginUrl.password ||
    !requestId.trim()
  )
    return null
  const markerValue = requestId.trim()
  loginUrl.searchParams.set(TASK_MARKER, markerValue)
  const controller = new AbortController()
  const timeout = globalThis.setTimeout(
    () => controller.abort(),
    TRUSTED_TASK_TAB_TIMEOUT_MS,
  )
  let createdPublicId: string | null = null
  let mapped = false
  try {
    // The marker normally survives, but a site may normalise the URL before
    // the first poll. Remember our pre-existing numeric ids so the single
    // newly-created tab can still be identified without touching user tabs.
    const existingIds = new Set(
      (await queryTabs({}))
        .map((tab) => tab.id)
        .filter((id): id is number => typeof id === "number"),
    )
    const response = await fetch(`${TRUSTED_BROWSER_ORIGIN}/api/tabs/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: loginUrl.href }),
      signal: controller.signal,
    })
    const created = (await response.json()) as {
      ok?: boolean
      tabId?: unknown
    }
    if (
      !response.ok ||
      created.ok !== true ||
      typeof created.tabId !== "string" ||
      !/^t_[\w-]{4,80}$/.test(created.tabId)
    )
      return null
    createdPublicId = created.tabId
    let latestTabs: browser.tabs.Tab[] | null = null
    for (let attempt = 0; attempt < 20; attempt++) {
      if (controller.signal.aborted) return null
      latestTabs = await queryTabs({})
      const matches = latestTabs.filter((tab) => {
        if (typeof tab.id !== "number" || !tab.url) return false
        try {
          const url = new URL(tab.url)
          return (
            url.origin === origin &&
            url.pathname === loginUrl.pathname &&
            url.searchParams.get(TASK_MARKER) === markerValue
          )
        } catch {
          return false
        }
      })
      if (matches.length === 1) {
        mapped = true
        return { tabId: matches[0]!.id!, publicTabId: createdPublicId }
      }
      if (matches.length > 1) return null
      const fresh = latestTabs.filter(
        (tab) =>
          typeof tab.id === "number" &&
          !existingIds.has(tab.id) &&
          (tab.url === undefined ||
            tab.url.startsWith(`${origin}/`) ||
            tab.url === "about:blank"),
      )
      if (fresh.length === 1) {
        mapped = true
        return { tabId: fresh[0]!.id!, publicTabId: createdPublicId }
      }
      if (fresh.length > 1) return null
      await new Promise((resolve) => globalThis.setTimeout(resolve, 100))
    }
    // A root page may be an unfinished navigation with no committed URL yet.
    // At this point the only newly-created numeric id that did not exist before
    // our request is our own task tab. Still refuse if ownership is ambiguous.
    if (latestTabs) {
      const fresh = latestTabs.filter(
        (tab) =>
          typeof tab.id === "number" &&
          !existingIds.has(tab.id) &&
          (tab.url === undefined ||
            tab.url === "" ||
            tab.url === "about:blank" ||
            tab.url.startsWith(`${origin}/`)),
      )
      if (fresh.length === 1) {
        mapped = true
        return { tabId: fresh[0]!.id!, publicTabId: createdPublicId }
      }
    }
    return null
  } catch {
    return null
  } finally {
    globalThis.clearTimeout(timeout)
    if (createdPublicId && !mapped) {
      await fetch(`${TRUSTED_BROWSER_ORIGIN}/api/tabs/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tabId: createdPublicId }),
        signal: AbortSignal.timeout(2_000),
      }).catch(() => undefined)
    }
  }
}
