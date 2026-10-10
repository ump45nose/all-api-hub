import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  triggerCheckinPageAction,
  waitForTurnstileToken,
} from "~/entrypoints/content/messageHandlers/utils/turnstileGuard"

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = ""
  globalThis.__aahTurnstilePreTriggerState = undefined
  globalThis.__aahTurnstileAutoStartState = undefined
  // jsdom has no layout; simulate visible controls, respecting hidden ancestors.
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
    function (this: HTMLElement) {
      return (this.closest("[hidden]")
        ? []
        : [{ width: 100, height: 30 }]) as unknown as DOMRectList
    },
  )
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function button(text = "立即签到") {
  const el = document.createElement("button")
  el.textContent = text
  document.body.append(el)
  return el
}

async function wait() {
  const pending = waitForTurnstileToken({
    requestId: "test",
    timeoutMs: 1800,
    preTrigger: { kind: "checkinButton" },
  })
  await vi.runAllTimersAsync()
  return pending
}

describe("Turnstile check-in page activation", () => {
  it("opens a deferred widget despite a preloaded script and dispatches only one click", async () => {
    document.body.innerHTML =
      '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>'
    const target = button()
    const click = vi.fn(() => {
      const widget = document.createElement("div")
      widget.className = "cf-turnstile"
      widget.innerHTML = '<input name="cf-turnstile-response" value="">'
      document.body.append(widget)
    })
    target.addEventListener("click", click)
    const result = await wait()
    expect(click).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      status: "timeout",
      preTrigger: { clicked: true, reason: "clicked" },
    })
  })

  it("opens the widget when an empty response field is in a hidden wrapper", async () => {
    document.body.innerHTML =
      '<div hidden><input name="cf-turnstile-response"></div>'
    const click = vi.fn()
    button().addEventListener("click", click)
    await wait()
    expect(click).toHaveBeenCalledTimes(1)
  })

  it("does not re-open a rendered widget whose iframe is inside a closed shadow root", async () => {
    document.body.innerHTML =
      '<div><div id="host"></div><input name="cf-turnstile-response"></div>'
    document
      .querySelector("#host")!
      .attachShadow({ mode: "closed" }).innerHTML = "<iframe></iframe>"
    const click = vi.fn()
    button().addEventListener("click", click)
    await wait()
    expect(click).not.toHaveBeenCalled()
  })

  it("does not replay a page submission even when no widget appears", async () => {
    const click = vi.fn()
    button().addEventListener("click", click)
    const result = await wait()
    expect(click).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      status: "not_present",
      preTrigger: { clicked: true },
    })
  })

  it("ignores disabled and hidden controls when selecting the page action", async () => {
    const disabled = button("签到")
    disabled.disabled = true
    const hidden = button("签到")
    hidden.hidden = true
    const disabledClick = vi.fn(),
      hiddenClick = vi.fn(),
      visibleClick = vi.fn()
    disabled.addEventListener("click", disabledClick)
    hidden.addEventListener("click", hiddenClick)
    button().addEventListener("click", visibleClick)
    await wait()
    expect(visibleClick).toHaveBeenCalledTimes(1)
    expect(disabledClick).not.toHaveBeenCalled()
    expect(hiddenClick).not.toHaveBeenCalled()
  })

  it("reports activation exceptions and never retries that uncertain action", async () => {
    const target = button()
    const click = vi.spyOn(target, "click").mockImplementation(() => {
      throw new Error("failed")
    })
    const result = await wait()
    expect(click).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      preTrigger: {
        status: "error",
        clicked: false,
        reason: "unexpectedError",
      },
    })
  })

  it("does not activate a button when a valid response token already exists", async () => {
    document.body.innerHTML =
      '<input name="cf-turnstile-response" value="valid-token">'
    const click = vi.fn()
    button().addEventListener("click", click)
    expect(await wait()).toMatchObject({
      status: "token_obtained",
      token: "valid-token",
    })
    expect(click).not.toHaveBeenCalled()
  })

  it("dispatches a single click for the direct page-action handler", () => {
    const click = vi.fn()
    button().addEventListener("click", click)
    const result = triggerCheckinPageAction({
      requestId: "direct",
      trigger: { kind: "checkinButton" },
    })
    expect(result.clicked).toBe(true)
    expect(click).toHaveBeenCalledTimes(1)
  })
})
