import { RuntimeActionIds } from "~/constants/runtimeActions"
import { SITE_TYPES } from "~/constants/siteType"
import { readAccountBrowserIdentityFromTab } from "~/services/accountBrowserSession/identityReader"
import {
  PERSONAL_CHECKIN_PAGES,
  PERSONAL_CHECKIN_SITES,
  type PersonalCheckinResult,
  type PersonalCheckinSite,
} from "~/services/checkin/personalGroup/siteActions"
import {
  TEMP_CONTEXT_TASK_KINDS,
  type ProtectionBypassExecution,
} from "~/services/protectionBypass/contracts"
import { AuthTypeEnum } from "~/types"
import type { TempWindowRequestSource } from "~/types/tempWindowFetch"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { getLocalStorageValues } from "~/utils/browser/storage"
import {
  createTab,
  getAllTabs,
  getTab,
  reloadTab,
  removeTab,
  updateTab,
} from "~/utils/browser/tabs"
import { tempWindowFetch } from "~/utils/browser/tempWindowFetch"

export const PERSONAL_CHECKIN_STORAGE_KEY = "personalGroupCheckinResultsV1"

export interface PersonalGroupCheckinRun {
  day: string
  completedAt: number
  results: PersonalCheckinResult[]
}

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

/** Run one site. */
export async function runOneSite(
  site: PersonalCheckinSite,
  execution: ProtectionBypassExecution,
  surface: TempWindowRequestSource,
  expectedUserId?: string,
): Promise<PersonalCheckinResult> {
  let createdTabId: number | undefined
  let tabId: number | undefined
  let keepCreatedTab = false
  let previousActiveTabId: number | undefined
  try {
    const tabs = await getAllTabs()
    const existing = tabs
      .filter((tab) => canReuseTab(site, tab.url))
      .sort((a, b) => Number(b.active) - Number(a.active))[0]
    if (existing?.id != null) {
      tabId = existing.id
    } else {
      const created = await createTab(PERSONAL_CHECKIN_PAGES[site], false)
      if (created?.id == null) return { site, outcome: "unavailable" }
      tabId = created.id
      createdTabId = created.id
    }

    await waitForTabReady(tabId)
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
        siteType: SITE_TYPES.WONG_GONGYI,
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
    const executeInTab = async (): Promise<PersonalCheckinResult> => {
      const response = await sendTabMessageWithRetry<{
        success?: boolean
        result?: PersonalCheckinResult
      }>(tabId!, {
        action: RuntimeActionIds.ContentRunPersonalSiteCheckin,
        site,
      })
      return response?.success && response.result?.site === site
        ? response.result
        : { site, outcome: "uncertain" }
    }
    let result = await executeInTab()

    if (result.outcome === "verification_required") {
      // Only the read-only page/status GET is retried through the existing
      // Cloudflare helper. The site action itself then starts again with a
      // fresh status read; a previously dispatched POST is never replayed.
      const pageUrl = PERSONAL_CHECKIN_PAGES[site]
      const challenge = await tempWindowFetch({
        originUrl: new URL(pageUrl).origin,
        fetchUrl:
          site === PERSONAL_CHECKIN_SITES.WisArt
            ? "https://wisart.kuaileshifu.com/api/points/checkin"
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
    if (previousActiveTabId != null) {
      await updateTab(previousActiveTabId, { active: true }).catch(() => {})
    }
    if (createdTabId != null && !keepCreatedTab) {
      await removeTab(createdTabId).catch(() => {})
    }
  }
}

/** Get last personal group checkin run. */
export async function getLastPersonalGroupCheckinRun(): Promise<PersonalGroupCheckinRun | null> {
  const stored = await getLocalStorageValues(PERSONAL_CHECKIN_STORAGE_KEY)
  const value: unknown = stored[PERSONAL_CHECKIN_STORAGE_KEY]
  return value && typeof value === "object"
    ? (value as PersonalGroupCheckinRun)
    : null
}
