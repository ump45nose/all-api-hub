import { RuntimeActionIds } from "~/constants/runtimeActions"
import { readAccountBrowserIdentityFromTab } from "~/services/accountBrowserSession/identityReader"
import { openTrustedOAuthTaskTab } from "~/services/browserLogin/trustedOAuthTaskTab"
import { recoverCheckinBrowserLogin } from "~/services/checkin/autoCheckin/providers/checkinBrowserLoginRecovery"
import {
  PERSONAL_CHECKIN_PAGES,
  PERSONAL_CHECKIN_SITES,
  WISART_CHECKIN_API_URL,
  type PersonalCheckinResult,
  type PersonalCheckinSite,
} from "~/services/checkin/personalGroup/siteActions"
import { PERSONAL_BROWSER_CHECKIN_SITES } from "~/services/personalSites/sites"
import { clickTurnstileWithBrowserRelay } from "~/services/protectionBypass/browserRelayTurnstile"
import {
  TEMP_CONTEXT_TASK_KINDS,
  type ProtectionBypassExecution,
} from "~/services/protectionBypass/contracts"
import {
  getTrustedTaskTabId,
  registerTrustedTaskTab,
  unregisterTrustedTaskTab,
} from "~/services/protectionBypass/trustedTaskTabs"
import { AuthTypeEnum } from "~/types"
import type { TempWindowRequestSource } from "~/types/tempWindowFetch"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { executeMainWorldFunction } from "~/utils/browser/scripting"
import {
  createTab,
  getAllTabs,
  getTab,
  reloadTab,
  removeTab,
  updateTab,
} from "~/utils/browser/tabs"
import { tempWindowFetch } from "~/utils/browser/tempWindowFetch"
import { safeRandomUUID } from "~/utils/core/identifier"

import { restorePersonalBrowserLogin } from "./browserLogin"

/** Can reuse tab. */
function canReuseTab(
  site: PersonalCheckinSite,
  url: string | undefined,
): boolean {
  if (!url) return false
  try {
    const actual = new URL(url)
    const target = new URL(PERSONAL_CHECKIN_PAGES[site])
    if (actual.origin !== target.origin) return false
    if (site === PERSONAL_CHECKIN_SITES.WisArt) return true
    return actual.pathname === target.pathname
  } catch {
    return false
  }
}

/** Wait for tab ready. */
async function waitForTabReady(tabId: number): Promise<void> {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const tab = await getTab(tabId)
    if (tab.status === "complete") return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

let personalTabQueue: Promise<void> = Promise.resolve()

/** Serializes personal browser-tab check-ins to prevent multi-tab network bursts and active-tab focus races. */
async function enqueuePersonalTabTask<T>(task: () => Promise<T>): Promise<T> {
  const previous = personalTabQueue
  let release!: () => void
  personalTabQueue = new Promise<void>((resolve) => {
    release = resolve
  })
  await previous
  try {
    return await task()
  } finally {
    release()
  }
}

/** Run one site. */
export async function runOneSite(
  site: PersonalCheckinSite,
  execution: ProtectionBypassExecution,
  surface: TempWindowRequestSource,
  expectedUserId?: string,
  expectedUsername?: string,
): Promise<PersonalCheckinResult> {
  return enqueuePersonalTabTask(() =>
    runOneSiteInTab(site, execution, surface, expectedUserId, expectedUsername),
  )
}

/** Executes one personal site check-in inside a browser tab once admitted by the queue. */
async function runOneSiteInTab(
  site: PersonalCheckinSite,
  execution: ProtectionBypassExecution,
  surface: TempWindowRequestSource,
  expectedUserId?: string,
  expectedUsername?: string,
): Promise<PersonalCheckinResult> {
  let createdTabId: number | undefined
  let tabId: number | undefined
  let keepCreatedTab = false
  let previousActiveTabId: number | undefined
  try {
    const tabs = await getAllTabs()
    // An authenticated console left open across midnight can display
    // yesterday's result. Open a fresh page for identity-bound checks.
    const useFreshPage =
      site === PERSONAL_CHECKIN_SITES.FortyTwo ||
      site === PERSONAL_CHECKIN_SITES.Huan ||
      site === PERSONAL_CHECKIN_SITES.Ccwu ||
      site === PERSONAL_CHECKIN_SITES.Keungliang
    const existing = useFreshPage
      ? undefined
      : tabs
          .filter((tab) => canReuseTab(site, tab.url))
          .sort((a, b) => Number(b.active) - Number(a.active))[0]
    if (existing?.id != null) {
      tabId = existing.id
    } else {
      const pageUrl = PERSONAL_CHECKIN_PAGES[site]
      const trusted =
        site === PERSONAL_CHECKIN_SITES.Keungliang
          ? await openTrustedOAuthTaskTab(
              new URL(pageUrl).origin,
              "/",
              safeRandomUUID("keung-checkin-task"),
            ).catch(() => null)
          : null
      if (trusted) {
        tabId = trusted.tabId
        createdTabId = trusted.tabId
        registerTrustedTaskTab(trusted.tabId, trusted.publicTabId)
      } else {
        const created = await createTab(pageUrl, false)
        if (created?.id == null) return { site, outcome: "unavailable" }
        tabId = created.id
        createdTabId = created.id
      }
    }

    await waitForTabReady(tabId)
    if (site === PERSONAL_CHECKIN_SITES.Keungliang) {
      if (
        !(await restorePersonalBrowserLogin(
          tabId,
          PERSONAL_CHECKIN_PAGES[site],
        ))
      )
        return { site, outcome: "authentication_required" }
      await waitForTabReady(tabId)
    }
    if (site === PERSONAL_CHECKIN_SITES.Wong) {
      if (!expectedUserId) return { site, outcome: "authentication_required" }
      previousActiveTabId = tabs.find(
        (tab) =>
          tab.windowId === (existing?.windowId ?? undefined) &&
          tab.active &&
          tab.id != null &&
          tab.id !== tabId,
      )?.id
      if (!existing?.active) await updateTab(tabId, { active: true })
      // Duplicate long-lived WONG tabs can show stale button state. Refresh
      // before the identity check and before the only possible mutation.
      await reloadTab(tabId)
      await waitForTabReady(tabId)
      const verifiedUserId = await readAccountBrowserIdentityFromTab({
        tabId,
        baseUrl: PERSONAL_CHECKIN_PAGES[site],
        siteType: PERSONAL_BROWSER_CHECKIN_SITES[site].siteType,
        candidateUserIds: [expectedUserId],
      })
      if (verifiedUserId !== expectedUserId)
        return { site, outcome: "authentication_required" }
    }
    if (existing?.id != null) {
      // Chrome does not always reinject an updated extension's content script
      // into already-open pages. Probe before any check-in mutation, and only
      // reload the page when its receiver is stale or absent.
      let ready = false
      try {
        const response = await sendTabMessageWithRetry<{ ready?: boolean }>(
          tabId,
          { action: RuntimeActionIds.ContentPersonalSiteCheckinReady },
          { maxAttempts: 1 },
        )
        ready = response?.ready === true
      } catch {
        // A missing receiver is safe to recover before dispatching a check-in.
      }
      if (!ready) {
        await reloadTab(tabId)
        await waitForTabReady(tabId)
      }
    }
    if (site === PERSONAL_CHECKIN_SITES.XiaoBai && expectedUserId) {
      const identityDeadline = Date.now() + 10_000
      let identity: string | null = null
      do {
        identity = await readAccountBrowserIdentityFromTab({
          tabId,
          baseUrl: PERSONAL_CHECKIN_PAGES[site],
          siteType: PERSONAL_BROWSER_CHECKIN_SITES.xiaobai.identitySiteType,
          candidateUserIds: [expectedUserId],
        })
        if (identity !== null) break
        await new Promise((resolve) => setTimeout(resolve, 500))
      } while (Date.now() < identityDeadline)
      if (identity !== expectedUserId)
        return { site, outcome: "authentication_required" }
    }
    if (createdTabId != null) {
      // Load completion precedes content-script registration on some cold tabs.
      // Retry only this readiness probe, before the single business dispatch.
      const ready = await sendTabMessageWithRetry<{ ready?: boolean }>(
        tabId,
        { action: RuntimeActionIds.ContentPersonalSiteCheckinReady },
        { maxAttempts: 5, delayMs: 100, frameId: 0 },
      )
      if (ready?.ready !== true) return { site, outcome: "unavailable" }
    }
    const executeInTab = async (): Promise<PersonalCheckinResult> => {
      const response = await sendTabMessageWithRetry<{
        success?: boolean
        result?: PersonalCheckinResult
      }>(
        tabId!,
        {
          action: RuntimeActionIds.ContentRunPersonalSiteCheckin,
          site,
          expectedUserId,
          expectedUsername,
        },
        useFreshPage ? { maxAttempts: 1 } : undefined,
      )
      return response?.success && response.result?.site === site
        ? response.result
        : { site, outcome: "uncertain" }
    }
    const needsKeungliangVerification =
      site === PERSONAL_CHECKIN_SITES.Keungliang
        ? await executeMainWorldFunction(
            tabId,
            async (username: string) => {
              const response = await fetch("/api/info", {
                credentials: "include",
                cache: "no-store",
              })
              if (!response.ok) return false
              const info = await response.json()
              return (
                info.logged_in === true &&
                info.username === username &&
                info.can_checkin === true
              )
            },
            [expectedUsername],
          )
        : false
    const verificationController = new AbortController()
    const trustedTaskTabId = getTrustedTaskTabId(tabId!)
    const verification =
      needsKeungliangVerification || site === PERSONAL_CHECKIN_SITES.XiaoBai
        ? clickTurnstileWithBrowserRelay({
            pageUrl: PERSONAL_CHECKIN_PAGES[site],
            signal: verificationController.signal,
            timeoutMs: 45_000,
            ...(trustedTaskTabId
              ? { preferredTaskTabId: trustedTaskTabId }
              : {}),
          }).catch(() => "unavailable")
        : undefined
    let result: PersonalCheckinResult
    try {
      result = await executeInTab()
    } finally {
      verificationController.abort()
      await verification
    }

    if (
      site === PERSONAL_CHECKIN_SITES.Huan &&
      result.outcome === "authentication_required"
    ) {
      // The original page has already proved it is signed out (no expected
      // account/button). Restore only that state, once, with Huan's native
      // LinuxDO OAuth; then rerun the read-only identity gate on a fresh page.
      // A healthy session never reaches this path and cannot be logged out.
      if (
        await recoverCheckinBrowserLogin({
          purpose: "huan",
          expectedUserId,
        })
      ) {
        await reloadTab(tabId)
        await waitForTabReady(tabId)
        result = await executeInTab()
      }
    }

    if (result.outcome === "verification_required" && !useFreshPage) {
      // Only the read-only page/status GET is retried through the existing
      // Cloudflare helper. The site action itself then starts again with a
      // fresh status read; a previously dispatched POST is never replayed.
      const pageUrl = PERSONAL_CHECKIN_PAGES[site]
      const challenge = await tempWindowFetch({
        originUrl: new URL(pageUrl).origin,
        fetchUrl:
          site === PERSONAL_CHECKIN_SITES.WisArt
            ? WISART_CHECKIN_API_URL
            : pageUrl,
        fetchOptions: { method: "GET", credentials: "include" },
        responseType: site === PERSONAL_CHECKIN_SITES.WisArt ? "json" : "text",
        tempContextTaskKind: TEMP_CONTEXT_TASK_KINDS.ExplicitPageFetch,
        authType: AuthTypeEnum.Cookie,
        tempWindowRequestSource: surface,
        protectionBypassExecution: execution,
      })
      if (challenge.success) {
        await reloadTab(tabId)
        await waitForTabReady(tabId)
        result = await executeInTab()
      }
    }

    if (result.outcome === "verification_required") {
      keepCreatedTab = createdTabId != null
      await updateTab(tabId, { active: true })
    }
    return result
  } catch {
    return { site, outcome: "uncertain" }
  } finally {
    if (createdTabId != null) unregisterTrustedTaskTab(createdTabId)
    if (previousActiveTabId != null) {
      await updateTab(previousActiveTabId, { active: true }).catch(() => {})
    }
    if (createdTabId != null && !keepCreatedTab) {
      await removeTab(createdTabId).catch(() => {})
    }
  }
}
