import { Storage } from "@plasmohq/storage"

import { STORAGE_LOCKS } from "~/services/core/storageKeys"
import { withExtensionStorageWriteLock } from "~/services/core/storageWriteLock"
import type { SiteAccount } from "~/types"
import type { CheckinAccountResult } from "~/types/autoCheckin"
import { clearAlarm, createAlarm } from "~/utils/browser/alarms"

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
interface Outbox {
  config: CenterConfig
  events: CenterEvent[]
  observed: Record<string, string>
  error?: string
  lastAck?: string
}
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
      await storage.set(key, { ...s, config, error: undefined })
    },
  )
  if (config.enabled)
    await createAlarm("ai-resource-center-delivery", {
      periodInMinutes: 1,
    })
  else await clearAlarm("ai-resource-center-delivery")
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
    reason === "authentication_required"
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
let delivering = false
/** Removes only events acknowledged by fn after a bounded delivery batch. */
export async function deliverCenterOutbox() {
  if (delivering) return
  delivering = true
  try {
    const s = await readCenterOutbox()
    if (!s.config.enabled || !s.events.length) return
    const batch = s.events.slice(0, 200)
    const response = await fetch(
      s.config.url.replace(/\/$/, "") + "/api/v1/ingest",
      {
        method: "POST",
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
        const s = await readCenterOutbox()
        await storage.set(key, {
          ...s,
          error:
            error instanceof Error ? error.message : "Center delivery failed",
        })
      },
    )
  } finally {
    delivering = false
  }
}
