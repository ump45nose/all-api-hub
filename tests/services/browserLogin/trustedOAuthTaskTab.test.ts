import { beforeEach, describe, expect, it, vi } from "vitest"

import { openTrustedOAuthTaskTab } from "~/services/browserLogin/trustedOAuthTaskTab"
import { queryTabs } from "~/utils/browser/tabs"

vi.mock("~/utils/browser/tabs", () => ({ queryTabs: vi.fn() }))

const origin = "https://ai.huan666.de"
const requestId = "fresh-task-123"
const jsonResponse = (value: unknown, ok = true) =>
  ({ ok, json: async () => value }) as Response

describe("trusted OAuth task tab ownership", () => {
  beforeEach(() => vi.resetAllMocks())

  it("maps only the fresh exact-marker tab created by the local trusted tool", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true, tabId: "t_NewTask123" }))
    vi.stubGlobal("fetch", fetchMock)
    vi.mocked(queryTabs)
      .mockResolvedValueOnce([
        { id: 1, url: `${origin}/` },
        { id: 2, url: "https://unrelated.example/" },
      ] as never)
      .mockResolvedValueOnce([
        { id: 1, url: `${origin}/` },
        { id: 2, url: "https://unrelated.example/" },
        { id: 41, url: `${origin}/?all_api_hub_oauth_task=${requestId}` },
      ] as never)
    await expect(
      openTrustedOAuthTaskTab(origin, "/", requestId),
    ).resolves.toEqual({
      tabId: 41,
      publicTabId: "t_NewTask123",
    })
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "http://127.0.0.1:18795/api/tabs/create",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          url: `${origin}/?all_api_hub_oauth_task=${requestId}`,
        }),
      }),
    )
  })

  it("tracks the one new numeric tab when the site removes the harmless marker", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ ok: true, tabId: "t_NewTask123" }))
    vi.stubGlobal("fetch", fetchMock)
    vi.mocked(queryTabs)
      .mockResolvedValueOnce([{ id: 1, url: `${origin}/` }] as never)
      .mockResolvedValue([
        { id: 1, url: `${origin}/` },
        { id: 51, url: `${origin}/sign-in` },
      ] as never)
    await expect(
      openTrustedOAuthTaskTab(origin, "/", requestId),
    ).resolves.toEqual({
      tabId: 51,
      publicTabId: "t_NewTask123",
    })
  })

  it("closes only its own Relay task and returns no tab when new-tab mapping is ambiguous", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true, tabId: "t_NewTask123" }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, closed: true }))
    vi.stubGlobal("fetch", fetchMock)
    vi.mocked(queryTabs)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([
        { id: 51, url: `${origin}/a` },
        { id: 52, url: `${origin}/b` },
      ] as never)
    await expect(
      openTrustedOAuthTaskTab(origin, "/", requestId),
    ).resolves.toBeNull()
    expect(fetchMock).toHaveBeenLastCalledWith(
      "http://127.0.0.1:18795/api/tabs/close",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ tabId: "t_NewTask123" }),
      }),
    )
  })

  it.each([
    ["plain http", "http://ai.huan666.de", "/"],
    ["different origin", origin, "https://unrelated.example/login"],
  ])(
    "rejects unsafe target (%s) without contacting the browser tool",
    async (_label, target, path) => {
      const fetchMock = vi.fn()
      vi.stubGlobal("fetch", fetchMock)
      await expect(
        openTrustedOAuthTaskTab(target, path, requestId),
      ).resolves.toBeNull()
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it("falls back without touching tabs if the trusted tool is not reachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("connection refused")),
    )
    vi.mocked(queryTabs).mockResolvedValue([
      { id: 1, url: `${origin}/` },
    ] as never)
    await expect(
      openTrustedOAuthTaskTab(origin, "/", requestId),
    ).resolves.toBeNull()
    expect(queryTabs).toHaveBeenCalledOnce()
  })
})
