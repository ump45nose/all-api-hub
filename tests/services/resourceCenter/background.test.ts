import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { initializeResourceCenter } from "~/services/resourceCenter/background"

const { config, stored } = vi.hoisted(() => ({
  config: {
    enabled: true,
    url: "https://center.example",
    token: "test-ingest-token",
  },
  stored: new Map<string, unknown>(),
}))

vi.mock("@plasmohq/storage", () => ({
  Storage: class {
    get(key: string) {
      return Promise.resolve(stored.get(key))
    }
    set(key: string, value: unknown) {
      stored.set(key, value)
      return Promise.resolve()
    }
  },
}))
vi.mock("~/services/accounts/accountStorage/accountQueries", () => ({
  accountQueries: { getAllAccountsOrThrow: async () => [] },
}))
vi.mock("~/services/accounts/refresh/refreshStoredAccount", () => ({
  refreshStoredAccount: vi.fn(),
}))
vi.mock("~/utils/browser/alarms", () => ({
  clearAlarm: vi.fn(),
  onAlarm: vi.fn(),
}))
vi.mock("~/utils/browser/runtimeMessages", () => ({
  onRuntimeMessage: vi.fn(),
}))
vi.mock("~/services/resourceCenter/outbox", () => ({
  CENTER_DELIVERY_ALARM: "ai-resource-center-delivery",
  readCenterOutbox: async () => ({ config }),
  deliverCenterOutbox: vi.fn(),
  ensureCenterDeliveryAlarm: vi.fn(),
}))

describe("Resource Center inventory delivery", () => {
  const send = vi.fn(
    async (_url: string, _request: RequestInit) =>
      new Response(null, { status: 204 }),
  )

  beforeEach(() => {
    stored.clear()
    stored.set("api_credential_profiles", {
      profiles: [
        {
          id: "profile",
          name: "Example",
          baseUrl: "https://provider.example",
          apiType: "openai",
          apiKey: "synthetic-api-key",
        },
      ],
    })
    send.mockClear()
    vi.stubGlobal("fetch", send)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it("keeps the inventory free of keys when the destination was not authorized at build time", async () => {
    vi.stubEnv(
      "VITE_PUBLIC_RESOURCE_CENTER_CREDENTIAL_ORIGIN",
      "https://other.example",
    )
    await initializeResourceCenter()

    expect(send).toHaveBeenCalledExactlyOnceWith(
      "https://center.example/api/v2/ingest/inventory",
      expect.objectContaining({ redirect: "error" }),
    )
    expect(send.mock.calls[0]?.[1].body).not.toContain("synthetic-api-key")
  })

  it("sends an unchanged profile only once to the authorized origin", async () => {
    vi.stubEnv("VITE_PUBLIC_RESOURCE_CENTER_CREDENTIAL_ORIGIN", config.url)
    await initializeResourceCenter()
    await initializeResourceCenter()

    const credentials = send.mock.calls.filter(([url]) =>
      url.endsWith("/credentials"),
    )
    expect(credentials).toHaveLength(1)
    expect(credentials[0]?.[1].body).toContain("synthetic-api-key")
  })
})
