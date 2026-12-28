import { clickTurnstileWithBrowserRelay } from "~/services/protectionBypass/browserRelayTurnstile"
import { getTrustedTaskTabId } from "~/services/protectionBypass/trustedTaskTabs"
import { executeMainWorldFunction } from "~/utils/browser/scripting"
import { getTab, reloadTab, updateTab } from "~/utils/browser/tabs"

const FLOWS: Record<string, { clientId: string; callback: string | null }> = {
  "https://api.llm.pm": {
    clientId: "ya8hCMUpCATo2kufrfFeJW4dizDvXFy0",
    callback: null,
  },
  "https://dash.free-ai.de5.net": {
    clientId: "R1o6INffu3guwskEFbZbanl6hustyR0d",
    callback: "/oauth/do",
  },
  "https://newapi-checkin.keungliang.dpdns.org": {
    clientId: "AseIUImA2f8OLaOf7HUvToOsi3Vw4JRn",
    callback: "/auth/callback",
  },
  "https://image.oaichat.cc": {
    clientId: "Dg00Ry4Elvmco2b1qvyNF2gBxAkH7kyq",
    callback: "/api/auth/oauth2/linuxdo/callback",
  },
  "https://runanytime.hxi.me": {
    clientId: "AHjK9O3FfbCXKpF6VXGBC60K21yJ2fYk",
    callback: null,
  },
}

/**
 * Restore an existing Linux DO login through each verified site's native flow.
 * This never enters credentials, creates accounts, or claims rewards. The
 * caller must still verify the returned site's account before a claim.
 */
export async function restorePersonalBrowserLogin(
  tabId: number,
  pageUrl: string,
): Promise<boolean> {
  const target = new URL(pageUrl)
  const flow = FLOWS[target.origin]
  if (!flow) return false
  const deadline = Date.now() + 45_000
  const dispatched = new Set<string>()
  const challengeController = new AbortController()
  // Only a check-in task tab that this run opened through the trusted browser
  // tool has an entry here. User tabs can never become verification targets.
  const trustedTaskTabId = getTrustedTaskTabId(tabId)
  const restore = async (): Promise<boolean> => {
    // Keungliang's deployed login button leads through /login directly to the
    // official LinuxDO authorize route. On our attached task tab, let the
    // already-verified native OAuth endpoint start that flow in one navigation
    // instead of racing a DOM click with an intermediate SPA navigation.
    if (
      trustedTaskTabId &&
      target.origin === "https://newapi-checkin.keungliang.dpdns.org"
    ) {
      try {
        const currentTab = await getTab(tabId)
        const current = new URL(currentTab.url || "about:blank")
        if (current.origin === target.origin) {
          const step = await executeMainWorldFunction(
            tabId,
            async (origin: string, allow: boolean) => {
              if (location.origin !== origin) return "unavailable"
              if (!allow) return "waiting"
              const ready =
                document
                  .querySelector('[data-role="user-panel"]')
                  ?.getClientRects().length &&
                document
                  .querySelector('[data-role="username"]')
                  ?.textContent?.trim() !== "-" &&
                document
                  .querySelector('[data-role="username"]')
                  ?.textContent?.trim()
              if (ready) return "ready"
              // The public native button is an actual login anchor. Follow the
              // site's own login route; no credentials/client_id are fabricated.
              const login = [
                ...document.querySelectorAll<HTMLAnchorElement>(
                  'a[href="/login"], a[href="/login/"]',
                ),
              ].find((a) => a.getClientRects().length > 0)
              if (login) {
                location.assign(login.href)
                return "started"
              }
              return "waiting"
            },
            [target.origin, !dispatched.has("site")],
          )
          if (step === "ready") return true
          if (step === "started") dispatched.add("site")
        }
      } catch {
        // A navigation may dispose this document; read fresh tab state below.
      }
    }
    while (Date.now() < deadline) {
      const tab = await getTab(tabId)
      if (tab.status === "loading") {
        await new Promise((resolve) => setTimeout(resolve, 400))
        continue
      }
      const current = new URL(tab.url || "about:blank")
      if (current.origin === target.origin) {
        const step = await executeMainWorldFunction(
          tabId,
          async (origin: string, allowClick: boolean) => {
            if (location.origin !== origin) return "unavailable"
            const visible = (element: Element | null) =>
              !!element &&
              element.getClientRects().length > 0 &&
              getComputedStyle(element).visibility !== "hidden"
            const link =
              document.querySelector<HTMLAnchorElement>('a[href="/login"]')
            const buttons = [
              ...document.querySelectorAll<HTMLButtonElement>("button"),
            ].filter(visible)
            if (origin === "https://image.oaichat.cc") {
              if (buttons.some((b) => b.textContent?.trim() === "退出登录")) {
                const token =
                  sessionStorage.getItem("ip_token") ||
                  localStorage.getItem("ip_token")
                if (!token) return "expired"
                try {
                  const response = await fetch("/api/status", {
                    credentials: "include",
                    headers: { Authorization: `Bearer ${token}` },
                    signal: AbortSignal.timeout(8_000),
                  })
                  if (response.status === 401) return "expired"
                  if (!response.ok) return "blocked"
                  const status = await response.json()
                  return status.user_id ? "ready" : "expired"
                } catch {
                  return "blocked"
                }
              }
              if (!allowClick) return "waiting"
              const login = buttons.find(
                (b) => b.textContent?.trim() === "使用 Linux.do 账号登录",
              )
              if (login && !login.disabled) {
                login.click()
                return "started"
              }
              const step =
                buttons.find((b) => b.textContent?.trim() === "OAuth2 登录") ??
                buttons.find((b) => b.textContent?.trim() === "立即登录")
              if (step && !step.disabled) step.click()
              return "waiting"
            }
            if (
              origin === "https://runanytime.hxi.me" &&
              location.pathname.startsWith("/console/") &&
              localStorage.getItem("user")
            )
              return "ready"
            if (
              location.pathname === "/" &&
              visible(document.querySelector('[data-role="user-panel"]')) &&
              document
                .querySelector('[data-role="username"]')
                ?.textContent?.trim() !== "-"
            )
              return "ready"
            if (
              location.pathname === "/profile" &&
              /(?:用户|User)\s*ID\s*\d+/i.test(document.body.innerText)
            )
              return "ready"
            if (!allowClick) return "waiting"
            if (visible(link) && link?.textContent?.includes("Linux Do")) {
              link.click()
              return "started"
            }
            const terms = document.querySelector<HTMLInputElement>(
              'input[type="checkbox"]',
            )
            const customTerms =
              document.querySelector<HTMLButtonElement>('[role="checkbox"]')
            if (terms && !terms.checked) terms.click()
            else if (customTerms?.getAttribute("aria-checked") === "false")
              customTerms.click()
            const button = buttons.find((b) =>
              /使用\s*Linux\s*\.?\s*do|Linux\s*DO|Linux\s*Do/i.test(
                b.innerText || b.textContent || "",
              ),
            )
            if (button && !button.disabled) {
              button.click()
              return "started"
            }
            return "waiting"
          },
          [target.origin, !dispatched.has("site")],
        )
        if (step === "blocked") return false
        if (step === "expired") {
          if (dispatched.has("reload")) return false
          dispatched.add("reload")
          await reloadTab(tabId)
        }
        if (step === "ready") {
          if (
            ["https://image.oaichat.cc", "https://runanytime.hxi.me"].includes(
              target.origin,
            ) &&
            current.pathname !== target.pathname
          ) {
            await updateTab(tabId, { url: pageUrl })
          } else return true
        }
        if (step === "started") {
          dispatched.add("site")
          if (
            !["https://image.oaichat.cc", "https://runanytime.hxi.me"].includes(
              target.origin,
            )
          )
            await updateTab(tabId, { active: true })
        }
      } else if (
        current.origin === "https://connect.linux.do" &&
        current.pathname === "/oauth2/authorize" &&
        current.searchParams.get("client_id") === flow.clientId &&
        current.searchParams.get("redirect_uri") ===
          (flow.callback === null ? null : target.origin + flow.callback)
      ) {
        if (
          trustedTaskTabId &&
          !dispatched.has("challenge") &&
          !dispatched.has("consent")
        ) {
          dispatched.add("challenge")
          // LinuxDO may show its official human-verification checkbox before
          // the native Allow link exists. Reuse the shared trusted-input click
          // only on this exact OAuth origin/path and only our new task tab.
          void clickTurnstileWithBrowserRelay({
            pageUrl: current.href,
            preferredTaskTabId: trustedTaskTabId,
            signal: challengeController.signal,
            timeoutMs: 25_000,
          }).catch(() => undefined)
        }
        if (!dispatched.has("consent")) {
          const step = await executeMainWorldFunction(
            tabId,
            (clientId: string, redirectUri: string | null) => {
              const u = new URL(location.href)
              if (
                u.origin !== "https://connect.linux.do" ||
                u.pathname !== "/oauth2/authorize" ||
                u.searchParams.get("client_id") !== clientId ||
                u.searchParams.get("redirect_uri") !== redirectUri
              )
                return false
              const links = [
                ...document.querySelectorAll<HTMLAnchorElement>(
                  'a[href^="/oauth2/approve/"]',
                ),
              ]
              if (links.length !== 1) return false
              links[0]!.click()
              return true
            },
            [
              flow.clientId,
              flow.callback === null ? null : target.origin + flow.callback,
            ],
          )
          if (step) dispatched.add("consent")
        }
      } else if (current.origin !== "about:" && current.origin !== "null")
        return false
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
    return false
  }
  try {
    return await restore()
  } finally {
    challengeController.abort()
  }
}
