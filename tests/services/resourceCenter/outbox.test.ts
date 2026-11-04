import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  configureCenter,
  deliverCenterOutbox,
  queueAccountObservations,
  queueCheckin,
  readCenterOutbox,
} from "~/services/resourceCenter/outbox"
import type { SiteAccount } from "~/types"

const memory = vi.hoisted(() => ({ value: undefined as any }))
vi.mock("@plasmohq/storage", () => ({
  Storage: class {
    async get() {
      return structuredClone(memory.value)
    }
    async set(_key: string, value: unknown) {
      memory.value = structuredClone(value)
    }
  },
}))
vi.mock("~/utils/browser/alarms", () => ({
  createAlarm: vi.fn(),
  clearAlarm: vi.fn(),
}))
vi.mock("wxt/browser", () => ({
  browser: { alarms: { create: vi.fn(), clear: vi.fn() } },
}))

const account = {
  id: "a",
  site_name: "Example",
  site_url: "https://example.com",
  account_info: { username: "main", quota: 500, access_token: "DO-NOT-EXPORT" },
  checkIn: {},
  health: { status: "healthy" },
  disabled: false,
  updated_at: 1,
  last_sync_time: 1,
} as SiteAccount
const result = {
  accountId: "a",
  accountName: "main",
  timestamp: 1,
  status: "success",
  reward: { quota: 20 },
} as const
beforeEach(async () => {
  memory.value = undefined
  await configureCenter({
    enabled: true,
    url: "http://fn:18321",
    token: "ingest-only",
  })
})
describe("center outbox", () => {
  it("persists one check-in event for duplicate callbacks, keeps it offline, and retries delivery without rerunning sign-in", async () => {
    await queueCheckin(account, result, "快速签到")
    await queueCheckin(account, result, "快速签到")
    expect((await readCenterOutbox()).events).toHaveLength(1)
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("offline"))
    await deliverCenterOutbox()
    expect((await readCenterOutbox()).events).toHaveLength(1)
    expect((await readCenterOutbox()).error).toBe("offline")
    globalThis.fetch = vi.fn(async (_url, init) => {
      if (init?.method !== "POST")
        return new Response(JSON.stringify({ accounts: [], reviewHours: 168 }))
      const event = JSON.parse(String(init?.body)).events[0]
      return new Response(JSON.stringify({ acknowledgedIds: [event.eventId] }))
    })
    await deliverCenterOutbox()
    expect((await readCenterOutbox()).events).toHaveLength(0)
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it("acknowledges only the sent batch and retains events appended during delivery", async () => {
    await queueCheckin(account, result, "自动签到")
    globalThis.fetch = vi.fn(async (_url, init) => {
      if (init?.method !== "POST")
        return new Response(JSON.stringify({ accounts: [], reviewHours: 168 }))
      await queueCheckin(account, { ...result, timestamp: 2 }, "自动重试")
      return new Response(
        JSON.stringify({
          acknowledgedIds: [
            JSON.parse(String(init?.body)).events[0].eventId,
            "not-sent",
          ],
        }),
      )
    })
    await deliverCenterOutbox()
    expect((await readCenterOutbox()).events.map((x) => x.occurredAt)).toEqual([
      new Date(2).toISOString(),
    ])
  })
  it("does not copy account tokens or duplicate unchanged balance observations", async () => {
    await queueAccountObservations([account])
    await queueAccountObservations([account])
    const s = await readCenterOutbox()
    expect(s.events).toHaveLength(1)
    expect(JSON.stringify(s.events)).not.toContain("DO-NOT-EXPORT")
    expect(s.events[0]?.unit).toBe("quota")
  })
})
