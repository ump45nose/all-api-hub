import { afterEach, describe, expect, it, vi } from "vitest"

import { clickTurnstileWithBrowserRelay } from "~/services/protectionBypass/browserRelayTurnstile"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("trusted OAuth task challenge", () => {
  it("uses only the preferred new task id even when Relay's tab URL index is stale", async () => {
    const pageUrl =
      "https://connect.linux.do/oauth2/authorize?response_type=code&client_id=example&state=example"
    const observation = {
      ok: true,
      url: pageUrl,
      title: "Authorize - LINUX DO Connect",
      readyState: "complete",
      background: false,
      diff: false,
      frames: [
        {
          id: "cf-frame",
          url: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/abc",
        },
      ],
      warnings: [],
      capturedAt: new Date().toISOString(),
      totalCharacters: 100,
      scope: "page",
      snapshot:
        '[ref_cf] checkbox "请验证您是真人" frame=cf-frame\n[ref_allow] link "允许"',
      end: true,
      truncated: false,
      observationId: "obs",
      nextCursor: null,
    }
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api/tabs")) {
        return new Response(
          JSON.stringify({
            ok: true,
            tabs: [
              { id: "t_UserTab", title: "Authorize", url: pageUrl },
              { id: "t_OurTask", title: "about:blank", url: "about:blank" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )
      }
      if (url.endsWith("/api/observe")) {
        const body = JSON.parse(String(init?.body))
        expect(body.tabId).toBe("t_OurTask")
        return new Response(JSON.stringify(observation), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      }
      if (url.endsWith("/api/actions")) {
        const body = JSON.parse(String(init?.body))
        expect(body.tabId).toBe("t_OurTask")
        expect(body.actions).toEqual([
          { type: "click", target: { ref: "ref_cf" } },
        ])
        return new Response(
          JSON.stringify({
            ok: true,
            task: {
              id: body.taskId,
              status: "completed",
              results: [{ type: "click", clicked: true, strategy: "ref" }],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )
      }
      throw new Error(`Unexpected Relay path: ${url}`)
    })
    vi.stubGlobal("fetch", fetchMock)

    await expect(
      clickTurnstileWithBrowserRelay({
        pageUrl,
        preferredTaskTabId: "t_OurTask",
        timeoutMs: 2_000,
        signal: new AbortController().signal,
      }),
    ).resolves.toBe("clicked")
    expect(
      fetchMock.mock.calls.some(
        ([, init]) =>
          String(init?.body).includes("t_UserTab") ||
          String(init?.body).includes("ref_allow"),
      ),
    ).toBe(false)
  })
})
