import { Storage } from "@plasmohq/storage"

import { STORAGE_LOCKS } from "~/services/core/storageKeys"
import { withExtensionStorageWriteLock } from "~/services/core/storageWriteLock"
import type { SiteAccount } from "~/types"
import type { CheckinAccountResult } from "~/types/autoCheckin"
import { clearAlarm, createAlarm, getAlarm } from "~/utils/browser/alarms"

export interface CenterConfig {
  enabled: boolean
  url: string
  token: string
}
export interface CenterEvent {
  eventId: string
  kind: "account" | "checkin"
  accountId: string
  occurredAt: string
  site: { name: string; url: string; checkinUrl?: string }
  name: string
  balance?: number
  unit?: string
  status?: string
  method?: string
  result?: string
  reason?: string
  reward?: string
}
export interface CenterCheckinRule {
  accountId: string
  reason: string
  detail: string
  archivedAt: string
  reviewAt: string
}
interface CenterCheckinPolicy {
  url: string
  accounts: CenterCheckinRule[]
  reviewHours: number
}
interface Outbox {
  checkinPolicy?: CenterCheckinPolicy
  checkinReviews?: Record<string, number>
  policyError?: string
  config: CenterConfig
  events: CenterEvent[]
  observed: Record<string, string>
  error?: string
  lastAck?: string
}
export const CENTER_DELIVERY_ALARM = "ai-resource-center-delivery"

const key = "aiResourceCenterOutbox"
const storage = new Storage({ area: "local" })
const empty = (): Outbox => ({
  config: { enabled: false, url: "", token: "" },
  events: [],
  observed: {},
})
/** Reads persistent delivery state without replacing a failed read. */
export async function readCenterOutbox(): Promise<Outbox> {
  return (await storage.get<Outbox>(key)) ?? empty()
}
/** Saves the fn destination and enables its delivery alarm. */
export async function configureCenter(config: CenterConfig) {
  if (config.enabled) {
    const url = new URL(config.url)
    if (!["http:", "https:"].includes(url.protocol) || !config.token)
      throw new Error("Invalid center address or ingest credential")
  }
  await withExtensionStorageWriteLock(
    STORAGE_LOCKS.AI_RESOURCE_CENTER,
    async () => {
      const s = await readCenterOutbox()
      const sameDestination =
        s.config.url === config.url && s.config.token === config.token
      await storage.set(key, {
        ...s,
        config,
        error: undefined,
        ...(sameDestination
          ? {}
          : {
              checkinPolicy: undefined,
              checkinReviews: {},
              policyError: undefined,
            }),
      })
    },
  )
  if (config.enabled) await ensureCenterDeliveryAlarm()
  else await clearAlarm(CENTER_DELIVERY_ALARM)
}

/** Restores an alarm lost on browser restart without postponing an existing one. */
export async function ensureCenterDeliveryAlarm() {
  if (!(await getAlarm(CENTER_DELIVERY_ALARM))) {
    await createAlarm(CENTER_DELIVERY_ALARM, { periodInMinutes: 1 })
  }
}
const accountFields = (a: SiteAccount) => ({
  accountId: a.id,
  name: a.account_info.username || a.site_name,
  site: {
    name: a.site_name,
    url: a.site_url,
    ...(a.checkIn.customCheckIn?.url
      ? { checkinUrl: a.checkIn.customCheckIn.url }
      : {}),
  },
})
/** Merges events atomically while retaining undelivered history. */
async function append(
  events: CenterEvent[],
  observed?: Record<string, string>,
) {
  await withExtensionStorageWriteLock(
    STORAGE_LOCKS.AI_RESOURCE_CENTER,
    async () => {
      const s = await readCenterOutbox()
      if (!s.config.enabled) return
      const ids = new Set(s.events.map((e) => e.eventId))
      const next = events.filter((e) => !ids.has(e.eventId))
      if (s.events.length + next.length > 10000)
        throw new Error(
          "Center outbox is full; deliver pending events before continuing",
        )
      await storage.set(key, {
        ...s,
        events: [...s.events, ...next],
        observed: { ...s.observed, ...observed },
      })
    },
  )
}
/** Enqueues changed account facts without credentials. */
export async function queueAccountObservations(
  accounts: readonly SiteAccount[],
) {
  const s = await readCenterOutbox()
  if (!s.config.enabled) return
  const events: CenterEvent[] = [],
    observed: Record<string, string> = {}
  for (const a of accounts) {
    const signature = JSON.stringify([
      a.last_sync_time,
      a.account_info.quota,
      a.disabled,
      a.health.status,
      a.checkIn.customCheckIn?.url,
    ])
    if (s.observed[a.id] === signature) continue
    observed[a.id] = signature
    events.push({
      ...accountFields(a),
      eventId: `account:${a.id}:${a.updated_at}:${a.last_sync_time}:${a.account_info.quota}:${a.disabled}`,
      kind: "account",
      occurredAt: new Date(
        a.last_sync_time || a.updated_at || Date.now(),
      ).toISOString(),
      balance: a.account_info.quota,
      unit: "quota",
      status: a.disabled ? "账号暂停" : "正常",
    })
  }
  if (events.length) await append(events, observed)
}
/** Records the existing execution result without executing check-in again. */
export async function queueCheckin(
  account: SiteAccount,
  result: CheckinAccountResult,
  method: string,
) {
  const statuses: Record<string, string> = {
    success: "成功",
    already_checked: "已签到",
    failed: "失败",
    uncertain: "待确认",
    skipped: "未执行",
  }
  const reason = result.reasonCode
  const status =
    reason === "balance_threshold" || reason === "site_ineligible"
      ? "无需签到"
      : reason === "already_checked_today"
        ? "已签到"
        : reason === "authentication_required"
          ? "需登录"
          : reason === "manual_verification_required"
            ? "需人工操作"
            : statuses[result.status] || "待确认"
  await append([
    {
      ...accountFields(account),
      eventId: `checkin:${account.id}:${result.timestamp}:${result.methodId || "none"}`,
      kind: "checkin",
      occurredAt: new Date(result.timestamp).toISOString(),
      method,
      result: status,
      ...(reason ? { reason } : {}),
      ...(result.reward ? { reward: `${result.reward.quota} quota` } : {}),
    },
  ])
}
let delivery: Promise<void> | undefined

/** Concurrent triggers share the background worker's current delivery. */
export function deliverCenterOutbox(): Promise<void> {
  return (delivery ??= deliverBatch().finally(() => {
    delivery = undefined
  }))
}

/** Removes only events acknowledged by the center after a bounded batch. */
async function deliverBatch() {
  const s = await readCenterOutbox()
  if (!s.config.enabled || !s.events.length) return
  try {
    const batch = s.events.slice(0, 200)
    const response = await fetch(
      s.config.url.replace(/\/$/, "") + "/api/v2/ingest/events",
      {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${s.config.token}`,
        },
        body: JSON.stringify({ events: batch }),
        signal: AbortSignal.timeout(15000),
      },
    )
    if (!response.ok) throw new Error(`Center HTTP ${response.status}`)
    const result = await response.json()
    if (!Array.isArray(result.acknowledgedIds))
      throw new Error("Center response has no acknowledgement")
    const allowed = new Set(batch.map((e) => e.eventId)),
      ack = new Set<string>(
        result.acknowledgedIds.filter(
          (id: unknown) => typeof id === "string" && allowed.has(id),
        ),
      )
    await withExtensionStorageWriteLock(
      STORAGE_LOCKS.AI_RESOURCE_CENTER,
      async () => {
        const current = await readCenterOutbox()
        if (!sameCenterConfig(current.config, s.config)) return
        await storage.set(key, {
          ...current,
          events: current.events.filter((e) => !ack.has(e.eventId)),
          lastAck: new Date().toISOString(),
          error: undefined,
        })
      },
    )
  } catch (error) {
    await withExtensionStorageWriteLock(
      STORAGE_LOCKS.AI_RESOURCE_CENTER,
      async () => {
        const current = await readCenterOutbox()
        if (!sameCenterConfig(current.config, s.config)) return
        await storage.set(key, {
          ...current,
          error:
            error instanceof Error ? error.message : "Center delivery failed",
        })
      },
    )
  }
}

/** Keeps a previous destination's response from modifying the current outbox. */
function sameCenterConfig(a: CenterConfig, b: CenterConfig): boolean {
  return a.enabled === b.enabled && a.url === b.url && a.token === b.token
}

/** Refreshes source-scoped execution holds without changing user account settings. */
export async function refreshCenterCheckinPolicy(): Promise<void> {
  const before = await readCenterOutbox()
  if (!before.config.enabled) return
  const url = before.config.url.replace(/\/$/, "")
  try {
    const response = await fetch(url + "/api/v2/ingest/checkin-policy", {
      headers: { Authorization: `Bearer ${before.config.token}` },
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw new Error(`Center policy HTTP ${response.status}`)
    const data: unknown = await response.json()
    if (!data || typeof data !== "object")
      throw new Error("Invalid center check-in policy")
    const policy = data as { accounts?: unknown; reviewHours?: unknown }
    if (
      !Array.isArray(policy.accounts) ||
      typeof policy.reviewHours !== "number" ||
      !Number.isFinite(policy.reviewHours) ||
      policy.reviewHours < 24 ||
      policy.accounts.some((row: unknown) => {
        if (!row || typeof row !== "object") return true
        const r = row as Record<string, unknown>
        return (
          typeof r.accountId !== "string" ||
          typeof r.reason !== "string" ||
          typeof r.detail !== "string" ||
          typeof r.archivedAt !== "string" ||
          typeof r.reviewAt !== "string" ||
          !Number.isFinite(Date.parse(r.reviewAt))
        )
      })
    )
      throw new Error("Invalid center check-in policy")
    await withExtensionStorageWriteLock(
      STORAGE_LOCKS.AI_RESOURCE_CENTER,
      async () => {
        const current = await readCenterOutbox()
        if (
          current.config.url !== before.config.url ||
          current.config.token !== before.config.token ||
          !current.config.enabled
        )
          return
        const accounts = policy.accounts as CenterCheckinRule[]
        const ids = new Set(accounts.map((r) => r.accountId))
        await storage.set(key, {
          ...current,
          checkinPolicy: {
            url,
            accounts,
            reviewHours: policy.reviewHours as number,
          },
          checkinReviews: Object.fromEntries(
            Object.entries(current.checkinReviews || {}).filter(([id]) =>
              ids.has(id),
            ),
          ),
          policyError: undefined,
        })
      },
    )
  } catch (error) {
    await withExtensionStorageWriteLock(
      STORAGE_LOCKS.AI_RESOURCE_CENTER,
      async () => {
        const current = await readCenterOutbox()
        if (
          current.config.url !== before.config.url ||
          current.config.token !== before.config.token
        )
          return
        await storage.set(key, {
          ...current,
          policyError:
            error instanceof Error
              ? error.message
              : "Center policy unavailable",
        })
      },
    )
  }
}

/** Finds a hold belonging to the currently configured center. */
function heldRule(
  state: Outbox,
  accountId: string,
): CenterCheckinRule | undefined {
  if (
    !state.config.enabled ||
    state.checkinPolicy?.url !== state.config.url.replace(/\/$/, "")
  )
    return
  return state.checkinPolicy.accounts.find((row) => row.accountId === accountId)
}

/** Computes the next permitted review from the server and local dispatch record. */
function reviewDue(
  state: Outbox,
  rule: CenterCheckinRule,
  now: number,
): boolean {
  const next = Math.max(
    Date.parse(rule.reviewAt),
    (state.checkinReviews?.[rule.accountId] || 0) +
      (state.checkinPolicy?.reviewHours || 168) * 3600000,
  )
  return now >= next
}

/** Leaves explicitly requested manual actions available. */
export async function centerArchivedCheckinIds(): Promise<string[]> {
  const state = await readCenterOutbox()
  return (state.checkinPolicy?.accounts || [])
    .filter(
      (rule) =>
        heldRule(state, rule.accountId) && !reviewDue(state, rule, Date.now()),
    )
    .map((rule) => rule.accountId)
}

/** Reserves a periodic review before dispatch, so retries and restarts cannot replay it. */
export async function claimCenterCheckinReview(
  accountId: string,
): Promise<boolean> {
  return withExtensionStorageWriteLock(
    STORAGE_LOCKS.AI_RESOURCE_CENTER,
    async () => {
      const state = await readCenterOutbox()
      const rule = heldRule(state, accountId)
      if (!rule) return true
      const now = Date.now()
      if (!reviewDue(state, rule, now)) return false
      await storage.set(key, {
        ...state,
        checkinReviews: { ...state.checkinReviews, [accountId]: now },
      })
      return true
    },
  )
}
