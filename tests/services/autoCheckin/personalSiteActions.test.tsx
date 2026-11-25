import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  runPersonalSiteCheckin,
  type PersonalCheckinSite,
} from "~/services/checkin/personalGroup/siteActions"

function context(site: PersonalCheckinSite, fetcher = vi.fn()) {
  const origins = {
    wong: "https://wzw.pp.ua",
    windhub: "https://windhub.cc",
    wisart: "https://wisart.kuaileshifu.com",
    pipi: "https://img.pipiwangcom.com",
    xiaobai: "https://token.dialoguedui.com",
    fengwind: "https://api-welfalre.fengwind.com",
    luckyg: "https://luckyg.131518.xyz",
    ddcat: "https://ddcat.pronhubcn.com",
    fortyTwo: "https://api.42x.shop",
    huan: "https://ai.huan666.de",
    ccwu: "https://32132.ccwu.cc",
    sudoBug: "https://sudobug.top",
    keungliang: "https://newapi-checkin.keungliang.dpdns.org",
  }
  return {
    origin: origins[site],
    document,
    fetcher: fetcher as unknown as typeof fetch,
  }
}

describe("personal check-in site actions", () => {
  beforeEach(() => {
    document.body.replaceChildren()
  })

  it("uses Ccwu's verified quota threshold without clicking anything", async () => {
    document.body.innerHTML = "<button>立即签到</button>"
    const button = vi.spyOn(document.querySelector("button")!, "click")
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: { id: 42 } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            enabled: true,
            can_checkin: false,
            block_reason: "您的额度已充足，无需签到",
            stats: { checked_in_today: false },
          },
        }),
      })
    await expect(
      runPersonalSiteCheckin("ccwu", {
        ...context("ccwu", fetcher),
        expectedUserId: "42",
      }),
    ).resolves.toMatchObject({ outcome: "balance_threshold" })
    expect(button).not.toHaveBeenCalled()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it("keeps SudoBug's unmet eligibility separate from a completed claim on both legacy and lizhiapi origins", async () => {
    document.body.innerHTML = `
      <span data-slot="status-badge">用户 ID 42</span>
      <section data-slot="card"><h3>每日签到</h3><button data-slot="button" disabled>签到暂时停领</button></section>
    `
    await expect(
      runPersonalSiteCheckin("sudoBug", {
        ...context("sudoBug"),
        expectedUserId: "42",
      }),
    ).resolves.toMatchObject({ outcome: "site_ineligible" })
    await expect(
      runPersonalSiteCheckin("sudoBug", {
        ...context("sudoBug"),
        origin: "https://lizhiapi.top",
        expectedUserId: "42",
      }),
    ).resolves.toMatchObject({ outcome: "site_ineligible" })
  })

  it("reads the external Keungliang eligibility only for the expected account", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        logged_in: true,
        username: "saved-user",
        quota: 21,
        quota_threshold: 20,
        can_checkin: false,
      }),
    })
    await expect(
      runPersonalSiteCheckin("keungliang", {
        ...context("keungliang", fetcher),
        expectedUsername: "different",
      }),
    ).resolves.toMatchObject({ outcome: "authentication_required" })
    await expect(
      runPersonalSiteCheckin("keungliang", {
        ...context("keungliang", fetcher),
        expectedUsername: "saved-user",
      }),
    ).resolves.toMatchObject({ outcome: "balance_threshold" })
  })

  it.each(["fortyTwo", "huan"] as const)(
    "checks in to %s only for the saved profile and reads back the same card",
    async (site) => {
      document.body.innerHTML = `
      <span data-slot="status-badge">用户 ID 42</span>
      <section data-slot="card"><h3>每日签到</h3><button data-slot="button">签到</button></section>
      <button>签到</button>
    `
      const button =
        document.querySelector<HTMLButtonElement>("[data-slot=button]")!
      const unrelated =
        document.querySelector<HTMLButtonElement>("body > button")!
      vi.spyOn(unrelated, "click")
      vi.spyOn(button, "click").mockImplementation(() => {
        button.textContent = "已签到"
        button.disabled = true
      })
      expect(
        await runPersonalSiteCheckin(site, {
          ...context(site),
          expectedUserId: "41",
        }),
      ).toMatchObject({ outcome: "authentication_required" })
      expect(button.click).not.toHaveBeenCalled()
      const matched = { ...context(site), expectedUserId: "42" }
      expect(await runPersonalSiteCheckin(site, matched)).toMatchObject({
        outcome: "success",
      })
      expect(await runPersonalSiteCheckin(site, matched)).toMatchObject({
        outcome: "already_checked",
      })
      expect(button.click).toHaveBeenCalledOnce()
      expect(unrelated.click).not.toHaveBeenCalled()
    },
  )

  it("does not click WONG after a fresh page reports checked in", async () => {
    document.body.innerHTML =
      '<button disabled><svg class="lucide-calendar-check"></svg>已签到</button>'
    const button = document.querySelector("button")!
    const click = vi.spyOn(button, "click")
    expect(await runPersonalSiteCheckin("wong", context("wong"))).toEqual({
      site: "wong",
      outcome: "already_checked",
    })
    expect(click).not.toHaveBeenCalled()
  })

  it("clicks WONG's own button once and waits for its checked label", async () => {
    document.body.innerHTML =
      '<button><svg class="lucide-calendar-check"></svg>签到</button>'
    const button = document.querySelector("button")!
    vi.spyOn(button, "click").mockImplementation(() => {
      button.innerHTML = '<svg class="lucide-calendar-check"></svg>已签到'
      button.disabled = true
    })
    expect(await runPersonalSiteCheckin("wong", context("wong"))).toEqual({
      site: "wong",
      outcome: "success",
    })
    expect(button.click).toHaveBeenCalledOnce()
  })

  it("leaves Windhub untouched when today's check-in is already confirmed", async () => {
    document.body.innerHTML = "<button disabled>今日已签到</button>"
    const button = document.querySelector("button")!
    const click = vi.spyOn(button, "click")
    expect(await runPersonalSiteCheckin("windhub", context("windhub"))).toEqual(
      {
        site: "windhub",
        outcome: "already_checked",
      },
    )
    expect(click).not.toHaveBeenCalled()
  })

  it("uses Windhub's own button and waits for its confirmed status", async () => {
    document.body.innerHTML = "<button>立即签到</button>"
    const button = document.querySelector("button")!
    vi.spyOn(button, "click").mockImplementation(() => {
      button.textContent = "今日已签到"
      button.disabled = true
    })
    expect(await runPersonalSiteCheckin("windhub", context("windhub"))).toEqual(
      {
        site: "windhub",
        outcome: "success",
      },
    )
    expect(button.click).toHaveBeenCalledOnce()
  })

  it("rejects another origin before reading credentials or clicking", async () => {
    const fetcher = vi.fn()
    document.body.innerHTML = '<button id="checkinBtn">签到</button>'
    const button = document.querySelector("button")!
    const click = vi.spyOn(button, "click")

    expect(
      await runPersonalSiteCheckin("pipi", {
        ...context("pipi", fetcher),
        origin: "https://example.com",
      }),
    ).toEqual({ site: "pipi", outcome: "unavailable" })
    expect(click).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it("does not post when WisArt already reports today's check-in", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        daily_checkin: { enabled: true, eligible: false, signed_today: true },
      }),
    })

    expect(
      await runPersonalSiteCheckin("wisart", context("wisart", fetcher)),
    ).toEqual({
      site: "wisart",
      outcome: "already_checked",
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0]?.[1]).toEqual({ credentials: "include" })
  })

  it("posts WisArt only after an eligible status and confirms by readback", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          daily_checkin: { enabled: true, eligible: true, signed_today: false },
        }),
      })
      .mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers() })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ daily_checkin: { signed_today: true } }),
      })

    expect(
      await runPersonalSiteCheckin("wisart", context("wisart", fetcher)),
    ).toEqual({
      site: "wisart",
      outcome: "success",
    })
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(fetcher.mock.calls[1]).toEqual([
      "https://wisart.kuaileshifu.com/api/points/checkin",
      { method: "POST", credentials: "include" },
    ])
  })

  it("reads ddcat's checked-in policy without clicking the button", async () => {
    document.body.innerHTML =
      '<button class="app-workspace-sidebar-checkin-claim">立即领取</button>'
    const button = document.querySelector("button")!
    const click = vi.spyOn(button, "click")
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        data: {
          policy: { checkedInToday: true, checkinBonusMicrocredits: 100000 },
        },
      }),
    })
    expect(
      await runPersonalSiteCheckin("ddcat", context("ddcat", fetcher)),
    ).toEqual({
      site: "ddcat",
      outcome: "already_checked",
    })
    expect(click).not.toHaveBeenCalled()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it("clicks ddcat's free claim once and confirms with independent readback", async () => {
    document.body.innerHTML =
      '<button class="app-workspace-sidebar-checkin-claim">立即领取</button>'
    const button = document.querySelector("button")!
    vi.spyOn(button, "click").mockImplementation(() => button.remove())
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          data: {
            policy: { checkedInToday: false, checkinBonusMicrocredits: 100000 },
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          data: {
            policy: { checkedInToday: true, checkinBonusMicrocredits: 100000 },
          },
        }),
      })
    expect(
      await runPersonalSiteCheckin("ddcat", context("ddcat", fetcher)),
    ).toEqual({
      site: "ddcat",
      outcome: "success",
    })
    expect(button.click).toHaveBeenCalledOnce()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it("does not click an already checked Pipi button", async () => {
    document.body.innerHTML =
      '<button id="checkinBtn" data-act="checkin" disabled>今日已签到</button>'
    const button = document.querySelector("button")!
    const click = vi.spyOn(button, "click")

    expect(await runPersonalSiteCheckin("pipi", context("pipi"))).toEqual({
      site: "pipi",
      outcome: "already_checked",
    })
    expect(click).not.toHaveBeenCalled()
  })

  it("clicks Pipi once and waits for the site to show checked in", async () => {
    document.body.innerHTML =
      '<button id="checkinBtn" data-act="checkin">签到 +100~200</button>'
    const button = document.querySelector("button")!
    button.addEventListener("click", () => {
      button.textContent = "今日已签到"
      button.disabled = true
    })
    const click = vi.spyOn(button, "click")

    expect(await runPersonalSiteCheckin("pipi", context("pipi"))).toEqual({
      site: "pipi",
      outcome: "success",
    })
    expect(click).toHaveBeenCalledTimes(1)
  })

  it("recognizes a Cloudflare status challenge without posting", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      headers: new Headers({ "cf-mitigated": "challenge" }),
    })
    expect(
      await runPersonalSiteCheckin("wisart", context("wisart", fetcher)),
    ).toEqual({
      site: "wisart",
      outcome: "verification_required",
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it("does not replay WisArt's POST when the connection is interrupted", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          daily_checkin: { enabled: true, eligible: true, signed_today: false },
        }),
      })
      .mockRejectedValueOnce(new Error("connection interrupted"))
    expect(
      await runPersonalSiteCheckin("wisart", context("wisart", fetcher)),
    ).toEqual({
      site: "wisart",
      outcome: "uncertain",
    })
    expect(
      fetcher.mock.calls.filter((call) => call[1]?.method === "POST"),
    ).toHaveLength(1)
  })

  it("recognizes XiaoBai's relative same-origin iframe URL", async () => {
    const frame = document.createElement("iframe")
    frame.src = "/checkin/?session=redacted"
    const frameDocument = document.implementation.createHTMLDocument()
    frameDocument.body.innerHTML =
      '<button id="checkin-button" disabled>今日已签到</button>'
    Object.defineProperty(frame, "contentDocument", { value: frameDocument })
    document.body.append(frame)
    expect(await runPersonalSiteCheckin("xiaobai", context("xiaobai"))).toEqual(
      {
        site: "xiaobai",
        outcome: "already_checked",
      },
    )
  })

  it("recognizes Fengwind's checked-in button inside the check-in panel", async () => {
    document.body.innerHTML =
      '<div role="tabpanel" id="reka-tabs-v-5-content-checkin"><button data-slot="button" disabled>已签到</button></div>'
    const button = document.querySelector("button")!
    const click = vi.spyOn(button, "click")
    expect(
      await runPersonalSiteCheckin("fengwind", context("fengwind")),
    ).toEqual({
      site: "fengwind",
      outcome: "already_checked",
    })
    expect(click).not.toHaveBeenCalled()
  })

  it("never draws from luckyg when a non-free chance exists", async () => {
    document.body.innerHTML = `
      <div class="text-center"><div>1</div><div>永久次数</div></div>
      <div class="text-center"><div>1</div><div>每日免费次数</div></div>
      <div class="text-center"><div>0</div><div>签到次数</div></div>
      <button aria-label="抽一次">抽</button>
      <button>花费 5 额度购买</button>`
    const buttons = [...document.querySelectorAll("button")]
    const clicks = buttons.map((button) => vi.spyOn(button, "click"))
    expect(await runPersonalSiteCheckin("luckyg", context("luckyg"))).toEqual({
      site: "luckyg",
      outcome: "unavailable",
    })
    for (const click of clicks) expect(click).not.toHaveBeenCalled()
  })

  it("uses only a free luckyg chance and never touches purchase", async () => {
    document.body.innerHTML = `
      <div class="text-center"><div>0</div><div>永久次数</div></div>
      <div class="text-center"><div>1</div><div>每日免费次数</div></div>
      <div class="text-center"><div>0</div><div>签到次数</div></div>
      <button aria-label="抽一次">抽</button>
      <button>花费 5 额度购买</button>`
    const draw =
      document.querySelector<HTMLButtonElement>('[aria-label="抽一次"]')!
    const purchase = [...document.querySelectorAll("button")][1]!
    draw.addEventListener("click", () => {
      const free = [...document.querySelectorAll("div")].find(
        (element) => element.textContent?.trim() === "每日免费次数",
      )!
      free.parentElement!.firstElementChild!.textContent = "0"
    })
    const drawClick = vi.spyOn(draw, "click")
    const purchaseClick = vi.spyOn(purchase, "click")
    expect(await runPersonalSiteCheckin("luckyg", context("luckyg"))).toEqual({
      site: "luckyg",
      outcome: "success",
    })
    expect(drawClick).toHaveBeenCalledTimes(1)
    expect(purchaseClick).not.toHaveBeenCalled()
  })

  it("waits for luckyg lottery counters to hydrate before deciding already_checked", async () => {
    setTimeout(() => {
      document.body.innerHTML = `
        <div class="text-center"><div>0</div><div>永久次数</div></div>
        <div class="text-center"><div>0</div><div>每日免费次数</div></div>
        <div class="text-center"><div>0</div><div>签到次数</div></div>
        <button aria-label="抽一次" disabled>抽</button>`
    }, 30)

    expect(await runPersonalSiteCheckin("luckyg", context("luckyg"))).toEqual({
      site: "luckyg",
      outcome: "already_checked",
    })
  })
})
