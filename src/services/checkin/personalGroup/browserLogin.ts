import { executeMainWorldFunction } from "~/utils/browser/scripting"
import { getTab, updateTab } from "~/utils/browser/tabs"

const FLOWS: Record<string, { clientId: string; callback: string }> = {
  "https://dash.free-ai.de5.net": {
    clientId: "R1o6INffu3guwskEFbZbanl6hustyR0d",
    callback: "/oauth/do",
  },
  "https://newapi-checkin.keungliang.dpdns.org": {
    clientId: "AseIUImA2f8OLaOf7HUvToOsi3Vw4JRn",
    callback: "/auth/callback",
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
  while (Date.now() < deadline) {
    const tab = await getTab(tabId)
    const current = new URL(tab.url || "about:blank")
    if (current.origin === target.origin) {
      if (current.pathname === target.pathname && target.pathname !== "/")
        return true
      const step = await executeMainWorldFunction(
        tabId,
        (origin: string, allowClick: boolean) => {
          if (location.origin !== origin) return "unavailable"
          const visible = (element: Element | null) =>
            !!element &&
            element.getClientRects().length > 0 &&
            getComputedStyle(element).visibility !== "hidden"
          const link =
            document.querySelector<HTMLAnchorElement>('a[href="/login"]')
          if (
            location.pathname === "/" &&
            visible(document.querySelector('[data-role="user-panel"]')) &&
            document
              .querySelector('[data-role="username"]')
              ?.textContent?.trim() !== "-"
          )
            return "ready"
          if (!allowClick) return "waiting"
          if (visible(link) && link?.textContent?.includes("Linux Do")) {
            link.click()
            return "started"
          }
          if (location.pathname !== "/sign-in") return "waiting"
          const terms = document.querySelector<HTMLInputElement>(
            'input[type="checkbox"]',
          )
          const customTerms =
            document.querySelector<HTMLButtonElement>('[role="checkbox"]')
          if (terms && !terms.checked) terms.click()
          else if (customTerms?.getAttribute("aria-checked") === "false")
            customTerms.click()
          const button = [
            ...document.querySelectorAll<HTMLButtonElement>("button"),
          ].find((b) => b.textContent?.trim() === "使用 Ⳑiƞսｘ Ｄᴏ 继续")
          if (button && !button.disabled) {
            button.click()
            return "started"
          }
          return "waiting"
        },
        [target.origin, !dispatched.has("site")],
      )
      if (step === "ready") return true
      if (step === "started") {
        dispatched.add("site")
        await updateTab(tabId, { active: true })
      }
    } else if (
      current.origin === "https://connect.linux.do" &&
      current.pathname === "/oauth2/authorize" &&
      current.searchParams.get("client_id") === flow.clientId &&
      current.searchParams.get("redirect_uri") === target.origin + flow.callback
    ) {
      if (!dispatched.has("consent")) {
        const step = await executeMainWorldFunction(
          tabId,
          (clientId: string, redirectUri: string) => {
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
            ].filter((a) => a.textContent?.trim() === "允许")
            if (links.length !== 1) return false
            links[0]!.click()
            return true
          },
          [flow.clientId, target.origin + flow.callback],
        )
        if (step) dispatched.add("consent")
      }
    } else if (current.origin !== "about:" && current.origin !== "null")
      return false
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  return false
}
