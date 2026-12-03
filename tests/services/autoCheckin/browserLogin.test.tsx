import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { restorePersonalBrowserLogin } from "~/services/checkin/personalGroup/browserLogin"
import { executeMainWorldFunction } from "~/utils/browser/scripting"
import { getTab, reloadTab, updateTab } from "~/utils/browser/tabs"

vi.mock("~/utils/browser/scripting", () => ({
  executeMainWorldFunction: vi.fn(),
}))
vi.mock("~/utils/browser/tabs", () => ({
  getTab: vi.fn(),
  reloadTab: vi.fn(),
  updateTab: vi.fn(),
}))

const image = "https://image.oaichat.cc"
const runanytime = "https://runanytime.hxi.me"
let current: URL

function page(url: string, html: string) {
  current = new URL(url)
  vi.stubGlobal("location", current)
  document.body.innerHTML = html
}

function consent(origin: string, clientId: string, callback?: string) {
  const url = new URL("https://connect.linux.do/oauth2/authorize")
  url.searchParams.set("client_id", clientId)
  if (callback) url.searchParams.set("redirect_uri", callback)
  page(url.href, '<a href="/oauth2/approve/test">允许</a>')
  document.querySelector("a")!.onclick = (event) => {
    event.preventDefault()
    if (origin === image) {
      page(image, "<button>退出登录</button>")
      localStorage.setItem("ip_token", "test-session")
    } else {
      page(`${runanytime}/console/token`, "<button>个人设置</button>")
      localStorage.setItem("user", JSON.stringify({ id: 14395 }))
    }
  }
}

function imageLogin() {
  page(image, "<button>立即登录</button>")
  document.querySelector("button")!.onclick = () => {
    document.body.innerHTML = "<button>OAuth2 登录</button>"
    document.querySelector("button")!.onclick = () => {
      document.body.innerHTML = "<button>使用 Linux.do 账号登录</button>"
      document.querySelector("button")!.onclick = () =>
        consent(
          image,
          "Dg00Ry4Elvmco2b1qvyNF2gBxAkH7kyq",
          `${image}/api/auth/oauth2/linuxdo/callback`,
        )
    }
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  for (const name of ["localStorage", "sessionStorage"]) {
    const values = new Map<string, string>()
    vi.stubGlobal(name, {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    })
  }
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    {},
  ] as unknown as DOMRectList)
  vi.mocked(getTab).mockImplementation(
    async () => ({ url: current.href, status: "complete" }) as browser.tabs.Tab,
  )
  vi.mocked(executeMainWorldFunction).mockImplementation(
    async (_tabId, fn, args = []) => fn(...args),
  )
  vi.mocked(updateTab).mockImplementation(async (_tabId, update) => {
    if (update.url) page(update.url, "<button>个人设置</button>")
    return {} as browser.tabs.Tab
  })
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json({ user_id: 5854 })),
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("native personal check-in browser login", () => {
  it("completes Image Playground's native three-step login and pinned consent in the background", async () => {
    imageLogin()
    const result = restorePersonalBrowserLogin(1, image)
    await vi.runAllTimersAsync()
    await expect(result).resolves.toBe(true)
    expect(current.origin).toBe(image)
    expect(updateTab).not.toHaveBeenCalled()
  })

  it("restores runanytime and returns to the requested check-in page", async () => {
    page(`${runanytime}/login`, "<button>使用 LinuxDO 继续</button>")
    document.querySelector("button")!.onclick = () =>
      consent(runanytime, "AHjK9O3FfbCXKpF6VXGBC60K21yJ2fYk")
    const result = restorePersonalBrowserLogin(
      1,
      `${runanytime}/console/personal`,
    )
    await vi.runAllTimersAsync()
    await expect(result).resolves.toBe(true)
    expect(updateTab).toHaveBeenCalledExactlyOnceWith(1, {
      url: `${runanytime}/console/personal`,
    })
  })

  it("reloads a visibly cached but expired Image session before its native login", async () => {
    page(image, "<button>退出登录</button>")
    localStorage.setItem("ip_token", "expired-test-session")
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ user_id: null }))
    vi.mocked(reloadTab).mockImplementation(async () => {
      imageLogin()
    })
    const result = restorePersonalBrowserLogin(1, image)
    await vi.runAllTimersAsync()
    await expect(result).resolves.toBe(true)
    expect(reloadTab).toHaveBeenCalledTimes(1)
  })

  it("keeps an active Image session without starting authorization", async () => {
    page(image, "<button>退出登录</button>")
    localStorage.setItem("ip_token", "test-session")
    await expect(restorePersonalBrowserLogin(1, image)).resolves.toBe(true)
    expect(reloadTab).not.toHaveBeenCalled()
    expect(updateTab).not.toHaveBeenCalled()
  })

  it("stops on an Image permission failure without starting login", async () => {
    page(image, "<button>退出登录</button>")
    localStorage.setItem("ip_token", "test-session")
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 403 }))
    await expect(restorePersonalBrowserLogin(1, image)).resolves.toBe(false)
    expect(reloadTab).not.toHaveBeenCalled()
  })

  it.each([
    "https://connect.linux.do/oauth2/authorize?client_id=unrelated",
    "https://connect.linux.do/oauth2/authorize?client_id=Dg00Ry4Elvmco2b1qvyNF2gBxAkH7kyq&redirect_uri=https://unrelated.example/callback",
    "https://linux.do/login",
  ])(
    "leaves an unexpected authorization or identity-provider login to the user (%s)",
    async (url) => {
      page(url, '<a href="/oauth2/approve/test">允许</a>')
      const click = vi.fn()
      document.querySelector("a")!.onclick = click
      const result = restorePersonalBrowserLogin(1, image)
      await vi.runAllTimersAsync()
      await expect(result).resolves.toBe(false)
      expect(click).not.toHaveBeenCalled()
    },
  )
})
