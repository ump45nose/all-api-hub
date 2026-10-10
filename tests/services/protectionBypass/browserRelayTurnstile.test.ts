import { afterEach, describe, expect, it, vi } from "vitest"

import { clickTurnstileWithBrowserRelay } from "~/services/protectionBypass/browserRelayTurnstile"

const PAGE_URL = "https://seekai.cc/profile"
const CF_FRAME_URL =
  "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/test"

function okJson(value: object): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })
}

function observation(params: {
  frameUrl?: string
  checkboxLine?: string
  background?: boolean
}) {
  return {
    ok: true,
    url: PAGE_URL,
    background: params.background ?? false,
    frames: [{ id: "CF_FRAME", url: params.frameUrl ?? CF_FRAME_URL }],
    snapshot:
      params.checkboxLine ??
      '[ref_1] checkbox "请验证您是真人" checked="false" frame=CF_FRAME',
  }
}

afterEach(() => vi.unstubAllGlobals())

describe("clickTurnstileWithBrowserRelay", () => {
  it("focuses a background widget and uses the fresh foreground reference", async () => {
    let foreground = false
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input)).pathname
        if (path === "/api/tabs")
          return okJson({ ok: true, tabs: [{ id: "target", url: PAGE_URL }] })
        if (path === "/api/observe")
          return okJson(
            observation({
              background: !foreground,
              checkboxLine: `[${foreground ? "ref_fresh" : "ref_stale"}] checkbox "Verify" checked="false" frame=CF_FRAME`,
            }),
          )
        const action = JSON.parse(init!.body as string).actions[0]
        if (action.type === "focus") {
          foreground = true
          return okJson({
            ok: true,
            task: {
              status: "completed",
              results: [{ type: "focus", focused: true }],
            },
          })
        }
        expect(action.target.ref).toBe("ref_fresh")
        return okJson({
          ok: true,
          task: {
            status: "completed",
            results: [{ type: "click", clicked: true, strategy: "cdp" }],
          },
        })
      },
    )
    vi.stubGlobal("fetch", fetchMock)
    await expect(
      clickTurnstileWithBrowserRelay({
        pageUrl: PAGE_URL,
        signal: new AbortController().signal,
      }),
    ).resolves.toBe("clicked")
    const actions = fetchMock.mock.calls.filter(
      ([input]) => new URL(String(input)).pathname === "/api/actions",
    )
    expect(actions).toHaveLength(2)
    expect(JSON.parse(actions[0]![1]!.body as string).actions).toEqual([
      { type: "focus" },
    ])
    expect(JSON.parse(actions[1]![1]!.body as string).actions).toEqual([
      { type: "click", target: { ref: "ref_fresh" } },
    ])
  })

  it("does not click after focus fails or loses its result", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname
      if (path === "/api/tabs")
        return okJson({ ok: true, tabs: [{ id: "target", url: PAGE_URL }] })
      if (path === "/api/observe")
        return okJson(observation({ background: true }))
      return okJson({ ok: false, code: "needs_foreground" })
    })
    vi.stubGlobal("fetch", fetchMock)
    await expect(
      clickTurnstileWithBrowserRelay({
        pageUrl: PAGE_URL,
        signal: new AbortController().signal,
      }),
    ).resolves.toBe("click_failed")
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it("does not dispatch a click after cancellation during observation", async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (new URL(String(input)).pathname === "/api/tabs")
        return okJson({ ok: true, tabs: [{ id: "target", url: PAGE_URL }] })
      controller.abort()
      return okJson(observation({}))
    })
    vi.stubGlobal("fetch", fetchMock)
    await expect(
      clickTurnstileWithBrowserRelay({
        pageUrl: PAGE_URL,
        signal: controller.signal,
      }),
    ).resolves.toBe("not_found")
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("clicks exactly one unchecked checkbox inside a Cloudflare frame", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        const path = new URL(String(input)).pathname
        if (path === "/api/tabs") {
          return okJson({ ok: true, tabs: [{ id: "target", url: PAGE_URL }] })
        }
        if (path === "/api/observe") return okJson(observation({}))
        return okJson({
          ok: true,
          task: {
            status: "completed",
            results: [{ type: "click", clicked: true }],
          },
        })
      },
    )
    vi.stubGlobal("fetch", fetchMock)

    await expect(
      clickTurnstileWithBrowserRelay({
        pageUrl: PAGE_URL,
        signal: new AbortController().signal,
      }),
    ).resolves.toBe("clicked")
    const actionsCall = fetchMock.mock.calls.find(
      ([input]) => new URL(String(input)).pathname === "/api/actions",
    )
    expect(JSON.parse(actionsCall?.[1]?.body as string)).toMatchObject({
      tabId: "target",
      actions: [{ type: "click", target: { ref: "ref_1" } }],
    })
    expect(
      fetchMock.mock.calls.filter(
        ([input]) => new URL(String(input)).pathname === "/api/actions",
      ),
    ).toHaveLength(1)
  })

  it("reports lost action evidence as unknown and never replays input", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname
      if (path === "/api/tabs") {
        return okJson({ ok: true, tabs: [{ id: "target", url: PAGE_URL }] })
      }
      if (path === "/api/observe") return okJson(observation({}))
      throw new Error("action response lost")
    })
    vi.stubGlobal("fetch", fetchMock)

    await expect(
      clickTurnstileWithBrowserRelay({
        pageUrl: PAGE_URL,
        signal: new AbortController().signal,
      }),
    ).resolves.toBe("click_unknown")
    expect(
      fetchMock.mock.calls.filter(
        ([input]) => new URL(String(input)).pathname === "/api/actions",
      ),
    ).toHaveLength(1)
  })

  it.each([
    {
      name: "rejected stale reference",
      reply: { ok: false, code: "stale_ref" },
      expected: "click_failed",
      status: 409,
    },
    {
      name: "interrupted mouse input",
      reply: {
        ok: true,
        task: {
          status: "failed",
          interruptedAction: { type: "click" },
          error: { code: "task_cancelled" },
        },
      },
      expected: "click_unknown",
      status: 200,
    },
    {
      name: "failed focus before mouse input",
      reply: {
        ok: true,
        task: { status: "failed", interruptedAction: { type: "focus" } },
      },
      expected: "click_failed",
      status: 200,
    },
    {
      name: "completion without input evidence",
      reply: { ok: true, task: { status: "completed", results: [] } },
      expected: "click_unknown",
      status: 200,
    },
    {
      name: "completed click followed by observation failure",
      reply: {
        ok: true,
        task: {
          status: "failed",
          results: [{ type: "click", clicked: true }],
          error: { code: "observation_failed" },
        },
      },
      expected: "clicked",
      status: 200,
    },
    {
      name: "unrelated task result",
      reply: {
        ok: true,
        task: {
          id: "job_unrelated",
          status: "completed",
          results: [{ type: "click", clicked: true }],
        },
      },
      expected: "click_unknown",
      status: 200,
    },
  ])(
    "classifies $name without fabricating successful input",
    async ({ reply, expected, status }) => {
      const diagnostic = vi.fn()
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input)).pathname
        if (path === "/api/tabs")
          return okJson({ ok: true, tabs: [{ id: "target", url: PAGE_URL }] })
        if (path === "/api/observe") return okJson(observation({}))
        return new Response(JSON.stringify(reply), { status })
      })
      vi.stubGlobal("fetch", fetchMock)
      await expect(
        clickTurnstileWithBrowserRelay({
          pageUrl: PAGE_URL,
          signal: new AbortController().signal,
          onDiagnostic: diagnostic,
        }),
      ).resolves.toBe(expected)
      expect(diagnostic).toHaveBeenLastCalledWith(
        expect.objectContaining({ stage: "action_result" }),
      )
      expect(
        fetchMock.mock.calls.filter(
          ([input]) => new URL(String(input)).pathname === "/api/actions",
        ),
      ).toHaveLength(1)
    },
  )

  it.each([false, true])(
    "polls the original task after a queued or lost acknowledgement (lost=%s)",
    async (lost) => {
      let taskId = ""
      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(String(input)).pathname
          if (path === "/api/tabs")
            return okJson({ ok: true, tabs: [{ id: "target", url: PAGE_URL }] })
          if (path === "/api/observe") return okJson(observation({}))
          if (path === "/api/actions") {
            const body = JSON.parse(init!.body as string)
            expect(body.async).toBe(true)
            taskId = body.taskId
            if (lost) throw new Error("ack lost")
            return okJson({
              ok: true,
              task: { id: taskId, status: "queued", results: [] },
            })
          }
          expect(path).toBe(`/api/tasks/${taskId}`)
          return okJson({
            ok: true,
            task: {
              id: taskId,
              status: "completed",
              results: [{ type: "click", clicked: true, strategy: "cdp" }],
            },
          })
        },
      )
      vi.stubGlobal("fetch", fetchMock)
      await expect(
        clickTurnstileWithBrowserRelay({
          pageUrl: PAGE_URL,
          signal: new AbortController().signal,
        }),
      ).resolves.toBe("clicked")
      expect(
        fetchMock.mock.calls.filter(
          ([input]) => new URL(String(input)).pathname === "/api/actions",
        ),
      ).toHaveLength(1)
    },
  )

  it("cancels pending input on abort and keeps completed-click evidence", async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname
      if (path === "/api/tabs")
        return okJson({ ok: true, tabs: [{ id: "target", url: PAGE_URL }] })
      if (path === "/api/observe") return okJson(observation({}))
      if (path === "/api/actions") {
        controller.abort()
        return okJson({ ok: true, task: { status: "running" } })
      }
      expect(path).toMatch(/\/api\/tasks\/job_[\w-]+\/cancel$/)
      return okJson({
        ok: true,
        task: {
          status: "cancelled",
          results: [{ type: "click", clicked: true }],
        },
      })
    })
    vi.stubGlobal("fetch", fetchMock)
    await expect(
      clickTurnstileWithBrowserRelay({
        pageUrl: PAGE_URL,
        signal: controller.signal,
      }),
    ).resolves.toBe("clicked")
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it("never clicks a checkbox outside the Cloudflare frame", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        const path = new URL(String(input)).pathname
        return path === "/api/tabs"
          ? okJson({ ok: true, tabs: [{ id: "target", url: PAGE_URL }] })
          : okJson(observation({ frameUrl: "https://example.com/widget" }))
      },
    )
    vi.stubGlobal("fetch", fetchMock)

    await expect(
      clickTurnstileWithBrowserRelay({
        pageUrl: PAGE_URL,
        signal: new AbortController().signal,
        timeoutMs: 1,
      }),
    ).resolves.toBe("not_found")
    expect(
      fetchMock.mock.calls.some(
        ([input]) => new URL(String(input)).pathname === "/api/actions",
      ),
    ).toBe(false)
  })

  it("does not repeat a checked challenge", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        const path = new URL(String(input)).pathname
        return path === "/api/tabs"
          ? okJson({ ok: true, tabs: [{ id: "target", url: PAGE_URL }] })
          : okJson(
              observation({
                checkboxLine:
                  '[ref_1] checkbox "请验证您是真人" disabled=true checked="true" frame=CF_FRAME',
              }),
            )
      },
    )
    vi.stubGlobal("fetch", fetchMock)

    await expect(
      clickTurnstileWithBrowserRelay({
        pageUrl: PAGE_URL,
        signal: new AbortController().signal,
      }),
    ).resolves.toBe("already_clicked")
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
