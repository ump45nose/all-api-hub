import {
  CHECK_IN_METHOD_AVAILABILITIES,
  CHECK_IN_METHOD_STATUS_EVIDENCE_SOURCES,
  CHECK_IN_METHOD_STATUS_OUTCOMES,
  CHECK_IN_METHOD_TODAY_STATUSES,
  CHECK_IN_PROVIDER_READINESS_REASONS,
} from "~/constants/checkIn"
import { RuntimeActionIds } from "~/constants/runtimeActions"
import { accountConfigStore } from "~/services/accounts/accountStorage/accountConfigStore"
import type { AutoCheckinProvider } from "~/services/checkin/autoCheckin/providers/contracts"
import { detectWithStatusReadback } from "~/services/checkin/autoCheckin/providers/detection"
import { prepareNewApiBrowserPage } from "~/services/checkin/autoCheckin/providers/newApiBrowserSession"
import type { SiteAccount } from "~/types"
import {
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
} from "~/types/autoCheckin"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { getAllTabs, getTab, reloadTab } from "~/utils/browser/tabs"

import {
  IMAGE_REWARD_SITES,
  type ImageRewardObservation,
  type ImageRewardSite,
} from "./protocol"
import { readImageRewardSession } from "./readSession"

/** Find image reward tab. */
export async function findImageRewardTab(site: ImageRewardSite) {
  const origin = IMAGE_REWARD_SITES[site].origin
  return (await getAllTabs()).find(
    (tab) =>
      tab.incognito !== true &&
      tab.id != null &&
      tab.url &&
      (() => {
        try {
          return new URL(tab.url).origin === origin
        } catch {
          return false
        }
      })(),
  )
}

/** Refresh a stale content receiver before any mutation, never after dispatch. */
export async function ensureImageRewardReceiver(tabId: number) {
  try {
    const ready = await sendTabMessageWithRetry<{
      ready?: boolean
      protocolVersion?: number
    }>(
      tabId,
      { action: RuntimeActionIds.ContentImageRewardReady },
      { maxAttempts: 1 },
    )
    if (ready.ready && ready.protocolVersion === 1) return
  } catch {
    /* The old content script may belong to the previous build. */
  }
  await reloadTab(tabId)
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if ((await getTab(tabId)).status === "complete") {
      try {
        const ready = await sendTabMessageWithRetry<{
          ready?: boolean
          protocolVersion?: number
        }>(
          tabId,
          { action: RuntimeActionIds.ContentImageRewardReady },
          { maxAttempts: 1 },
        )
        if (ready.ready && ready.protocolVersion === 1) return
      } catch {
        /* Wait for the current content receiver. */
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error("status_unavailable")
}

/** Matches. */
function matches(site: ImageRewardSite, account: SiteAccount) {
  try {
    return (
      account.site_type === site &&
      new URL(account.site_url).origin === IMAGE_REWARD_SITES[site].origin
    )
  } catch {
    return false
  }
}

/** Create image reward provider. */
export function createImageRewardProvider(
  site: ImageRewardSite,
): AutoCheckinProvider {
  const read: NonNullable<AutoCheckinProvider["getStatus"]> = async ({
    account,
    observedAt,
    signal,
  }) => {
    if (!account || !matches(site, account) || !account.account_info.id)
      return undefined
    const observation = await readImageRewardSession(
      site,
      String(account.account_info.id),
      account.account_info.access_token,
      signal,
    )
    return {
      outcome: CHECK_IN_METHOD_STATUS_OUTCOMES.Known,
      availability: observation.enabled
        ? CHECK_IN_METHOD_AVAILABILITIES.Enabled
        : CHECK_IN_METHOD_AVAILABILITIES.Disabled,
      today: observation.checked
        ? CHECK_IN_METHOD_TODAY_STATUSES.Checked
        : CHECK_IN_METHOD_TODAY_STATUSES.NotChecked,
      evidence: {
        source: CHECK_IN_METHOD_STATUS_EVIDENCE_SOURCES.Probe,
        observedAt,
      },
    }
  }
  return {
    requiresAuthoritativeStatusBeforeMutation: true,
    getReadiness: (account) =>
      matches(site, account) &&
      !!account.account_info.id &&
      (site !== "flowrealm" || !!account.account_info.access_token)
        ? { ready: true }
        : {
            ready: false,
            reason: CHECK_IN_PROVIDER_READINESS_REASONS.CredentialsMissing,
          },
    classifyStatusError: (error) =>
      error instanceof Error && error.message === "identity_mismatch"
        ? "identity_mismatch"
        : error instanceof Error && error.message === "authentication_required"
          ? "authentication_required"
          : "source_unavailable",
    prepareExecution: async (account) => {
      if (!matches(site, account)) throw new Error("identity_mismatch")
      const contract = IMAGE_REWARD_SITES[site]
      const resource = await prepareNewApiBrowserPage(
        contract.origin + contract.page,
      )
      try {
        const tab = await findImageRewardTab(site)
        if (tab?.id == null) throw new Error("status_unavailable")
        await ensureImageRewardReceiver(tab.id)
        if (site === "flowrealm") {
          // Recover only a currently logged-in matching user; never issue or
          // rotate a credential, and never replace another user's saved token.
          const response = await sendTabMessageWithRetry<{
            success?: boolean
            observation?: ImageRewardObservation
            accessToken?: string
          }>(
            tab.id,
            {
              action: RuntimeActionIds.ContentImportImageRewardSession,
              site,
              expectedUserId: String(account.account_info.id),
            },
            { maxAttempts: 1 },
          ).catch(() => null)
          if (
            response?.success &&
            response.observation?.userId === String(account.account_info.id) &&
            response.accessToken &&
            response.accessToken !== account.account_info.access_token
          ) {
            const previous = account.account_info.access_token
            const token = response.accessToken
            const updated = await accountConfigStore.mutate((config) => {
              const saved = config.accounts.find(
                (item) => item.id === account.id,
              )
              if (
                !saved ||
                !matches(site, saved) ||
                String(saved.account_info.id) !==
                  response.observation!.userId ||
                saved.account_info.access_token !== previous
              )
                return { changed: false, result: false }
              saved.account_info.access_token = token
              saved.updated_at = Date.now()
              return { changed: true, result: true }
            })
            if (!updated) throw new Error("authentication_required")
            account.account_info = {
              ...account.account_info,
              access_token: token,
            }
          }
        }
        return resource
      } catch (error) {
        await resource.release()
        throw error
      }
    },
    detect: (context) => detectWithStatusReadback(context, read),
    getStatus: read,
    checkIn: async (account, context) => {
      if (!("site_type" in account) || !matches(site, account))
        return {
          status: CHECKIN_RESULT_STATUS.FAILED,
          reasonCode: AUTO_CHECKIN_SKIP_REASON.ACCOUNT_DATA_MISSING,
        }
      const tab = await findImageRewardTab(site)
      if (tab?.id == null)
        return {
          status: CHECKIN_RESULT_STATUS.FAILED,
          reasonCode: AUTO_CHECKIN_SKIP_REASON.STATUS_UNAVAILABLE,
        }
      if (context.mutationLifecycle) context.mutationLifecycle.dispatched = true
      try {
        const response = await sendTabMessageWithRetry<{
          success?: boolean
          outcome?: string
        }>(
          tab.id,
          {
            action: RuntimeActionIds.ContentClaimImageReward,
            site,
            expectedUserId: String(account.account_info.id),
            accessToken: account.account_info.access_token,
          },
          { maxAttempts: 1 },
        )
        if (response.success && response.outcome === "success")
          return { status: CHECKIN_RESULT_STATUS.SUCCESS }
        if (response.success && response.outcome === "already_checked")
          return { status: CHECKIN_RESULT_STATUS.ALREADY_CHECKED }
      } catch {
        /* No second mutation after a lost runtime acknowledgement. */
      }
      return {
        status: CHECKIN_RESULT_STATUS.UNCERTAIN,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
      }
    },
  }
}
