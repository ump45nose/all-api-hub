import { PERSONAL_BROWSER_CHECKIN_SITES } from "~/services/personalSites/sites"

/** Browser-session check-ins for the user's independently hosted sites. */
export const PERSONAL_CHECKIN_SITES = {
  FortyTwo: "fortyTwo",
  Huan: "huan",
  Ccwu: "ccwu",
  Keungliang: "keungliang",
  Wong: "wong",
  Windhub: "windhub",
  WisArt: "wisart",
  Pipi: "pipi",
  XiaoBai: "xiaobai",
  Fengwind: "fengwind",
  LuckyG: "luckyg",
  Ddcat: "ddcat",
} as const

export type PersonalCheckinSite =
  (typeof PERSONAL_CHECKIN_SITES)[keyof typeof PERSONAL_CHECKIN_SITES]

export type PersonalCheckinOutcome =
  | "success"
  | "already_checked"
  | "verification_required"
  | "balance_threshold"
  | "site_ineligible"
  | "authentication_required"
  | "unavailable"
  | "uncertain"

export interface PersonalCheckinResult {
  site: PersonalCheckinSite
  outcome: PersonalCheckinOutcome
}

export const PERSONAL_CHECKIN_PAGES = Object.fromEntries(
  Object.entries(PERSONAL_BROWSER_CHECKIN_SITES).map(([site, config]) => [
    site,
    `${"checkInOrigin" in config ? config.checkInOrigin : config.origin}${config.checkInPath}`,
  ]),
) as Record<PersonalCheckinSite, string>

/** WisArt serves its read-only status GET and its check-in POST here. */
export const WISART_CHECKIN_API_URL = `${PERSONAL_BROWSER_CHECKIN_SITES.wisart.origin}/api/points/checkin`

/** Is personal checkin site. */
export function isPersonalCheckinSite(
  value: unknown,
): value is PersonalCheckinSite {
  return (
    typeof value === "string" &&
    Object.hasOwn(PERSONAL_BROWSER_CHECKIN_SITES, value)
  )
}

/** Is allowed origin. */
function isAllowedOrigin(site: PersonalCheckinSite, origin: string): boolean {
  return origin === new URL(PERSONAL_CHECKIN_PAGES[site]).origin
}

/** Wait until. */
async function waitUntil(
  condition: () => boolean,
  timeoutMs = 10_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (condition()) return true
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return condition()
}

/** Get xiao bai button. */
function getXiaoBaiButton(
  doc: Document,
  expectedUserId?: string,
): HTMLButtonElement | null {
  const frame = [
    ...doc.querySelectorAll<HTMLIFrameElement>("iframe[src]"),
  ].find((candidate) => {
    try {
      const { origin } = PERSONAL_BROWSER_CHECKIN_SITES.xiaobai
      const url = new URL(candidate.getAttribute("src") ?? "", origin)
      return (
        url.origin === origin &&
        url.pathname === "/checkin/" &&
        (!expectedUserId || url.searchParams.get("user_id") === expectedUserId)
      )
    } catch {
      return false
    }
  })
  try {
    return (
      frame?.contentDocument?.querySelector<HTMLButtonElement>(
        "#checkin-button",
      ) ?? null
    )
  } catch {
    return null
  }
}

/** Run button checkin. */
async function runButtonCheckin(
  site: PersonalCheckinSite,
  findButton: () => HTMLButtonElement | null,
  labels = { checked: "今日已签到", actions: ["签到", "立即签到", "今日签到"] },
): Promise<PersonalCheckinResult> {
  if (!(await waitUntil(() => !!findButton()))) {
    return { site, outcome: "authentication_required" }
  }

  const button = findButton()
  if (!button) return { site, outcome: "authentication_required" }
  if (button.textContent?.trim() === labels.checked) {
    return { site, outcome: "already_checked" }
  }
  if (
    button.disabled ||
    !labels.actions.includes(button.textContent?.trim() ?? "")
  ) {
    return { site, outcome: "unavailable" }
  }

  button.click()
  return {
    site,
    outcome: (await waitUntil(
      () => findButton()?.textContent?.trim() === labels.checked,
    ))
      ? "success"
      : "uncertain",
  }
}

/**
 * These profiles own the session bearer in memory. Their own
 * check-in card reads and writes /api/user/checkin. Match the rendered profile
 * identity and the exact card before pressing its claim button.
 */
async function runProfileCheckin(
  site:
    | typeof PERSONAL_CHECKIN_SITES.FortyTwo
    | typeof PERSONAL_CHECKIN_SITES.Huan,
  doc: Document,
  expectedUserId: string | undefined,
): Promise<PersonalCheckinResult> {
  const result = (outcome: PersonalCheckinOutcome) => ({ site, outcome })
  if (!expectedUserId) return result("authentication_required")

  const readUserId = () =>
    [...doc.querySelectorAll('[data-slot="status-badge"]')]
      .map(
        (badge) =>
          /^(?:用户 ID|User ID)\s+(\d+)$/i.exec(
            badge.textContent?.trim() ?? "",
          )?.[1],
      )
      .find(Boolean)
  if (
    !(await waitUntil(() => !!readUserId())) ||
    readUserId() !== expectedUserId
  )
    return result("authentication_required")

  const checked = /^(?:已签到|checked[ -]in)$/i
  const action = /^(?:签到|立即签到|check[ -]in(?: now)?)$/i
  const readButton = () => {
    if (readUserId() !== expectedUserId) return undefined
    const title = [...doc.querySelectorAll("h3")].find((heading) =>
      /^(?:每日签到|daily check[ -]in)$/i.test(
        heading.textContent?.trim() ?? "",
      ),
    )
    return [
      ...(title
        ?.closest('[data-slot="card"]')
        ?.querySelectorAll<HTMLButtonElement>('button[data-slot="button"]') ??
        []),
    ].find((button) => {
      const label = button.textContent?.trim() ?? ""
      return button.disabled ? checked.test(label) : action.test(label)
    })
  }
  if (!(await waitUntil(() => !!readButton()))) return result("unavailable")
  const button = readButton()
  if (!button) return result("unavailable")
  if (button.disabled) return result("already_checked")
  button.click()
  const needsVerification = () =>
    !!doc.querySelector(
      '[role="dialog"] iframe[src^="https://challenges.cloudflare.com/"]',
    )
  const confirmed = () => readButton()?.disabled === true
  await waitUntil(() => confirmed() || needsVerification())
  if (confirmed()) return result("success")
  return result(needsVerification() ? "verification_required" : "uncertain")
}

/** Verify the classic console's own session and daily status before using its action. */
async function runClassicNewApiCheckin(
  site:
    | typeof PERSONAL_CHECKIN_SITES.Ccwu
    | typeof PERSONAL_CHECKIN_SITES.Windhub,
  doc: Document,
  fetcher: typeof fetch,
  expectedUserId: string,
): Promise<PersonalCheckinResult> {
  const read = async (path: string) => {
    const response = await fetcher(path, {
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      headers: { "New-Api-User": expectedUserId },
    })
    return response.ok ? await response.json() : null
  }
  const profile = await read("/api/user/self")
  if (profile?.success !== true || String(profile.data?.id) !== expectedUserId)
    return { site, outcome: "authentication_required" }
  const now = new Date()
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
  const status = await read(`/api/user/checkin?month=${month}`)
  if (
    status?.success !== true ||
    typeof status.data?.stats?.checked_in_today !== "boolean"
  )
    return { site, outcome: "unavailable" }
  if (status.data.stats.checked_in_today)
    return { site, outcome: "already_checked" }
  if (
    site === PERSONAL_CHECKIN_SITES.Ccwu &&
    status.data.can_checkin === false &&
    status.data.block_reason === "您的额度已充足，无需签到"
  )
    return { site, outcome: "balance_threshold" }
  if (status.data.enabled !== true || status.data.can_checkin === false)
    return { site, outcome: "unavailable" }
  const labels = { checked: "今日已签到", actions: ["立即签到", "签到"] }
  return runButtonCheckin(
    site,
    () =>
      [...doc.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
        [labels.checked, ...labels.actions].includes(
          button.textContent?.trim() ?? "",
        ),
      ) ?? null,
    labels,
  )
}

/** The external console reports its own balance gate; eligible claims require its verification. */
async function checkKeungliangEligibility(
  doc: Document,
  fetcher: typeof fetch,
  expectedUsername: string | undefined,
): Promise<PersonalCheckinResult> {
  const site = PERSONAL_CHECKIN_SITES.Keungliang
  if (!expectedUsername) return { site, outcome: "authentication_required" }
  const response = await fetcher("/api/info", {
    credentials: "include",
    cache: "no-store",
    redirect: "error",
  })
  if (!response.ok) return { site, outcome: "unavailable" }
  const status = await response.json()
  if (status.logged_in !== true || status.username !== expectedUsername)
    return { site, outcome: "authentication_required" }
  if (
    status.can_checkin === false &&
    Number.isFinite(status.quota) &&
    Number.isFinite(status.quota_threshold) &&
    status.quota >= status.quota_threshold
  )
    return { site, outcome: "balance_threshold" }
  if (status.can_checkin !== true) return { site, outcome: "unavailable" }
  const button = doc.querySelector<HTMLButtonElement>(
    '[data-role="checkin-button"]',
  )
  if (!button || button.disabled || button.classList.contains("hidden"))
    return { site, outcome: "unavailable" }
  // The page opens its own verification and then performs its own PoW and
  // claim. Press once, and confirm only the server's dated receipt.
  button.click()
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const response = await fetcher("/api/info", {
      credentials: "include",
      cache: "no-store",
      redirect: "error",
    })
    if (response.ok) {
      const observed = await response.json()
      if (observed.logged_in !== true || observed.username !== expectedUsername)
        return { site, outcome: "uncertain" }
      if (observed.last_checkin?.checkin_date === today)
        return { site, outcome: "success" }
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  return { site, outcome: "uncertain" }
}

/**
 * The site's own button POSTs /api/v1/pc/checkin and changes to the checked
 * label only after the server accepts the request. The daily reward is free.
 */
async function runPipiCheckin(doc: Document): Promise<PersonalCheckinResult> {
  const site = PERSONAL_CHECKIN_SITES.Pipi
  const button = () =>
    doc.querySelector<HTMLButtonElement>("#checkinBtn[data-act='checkin']")
  if (!(await waitUntil(() => !!button()))) {
    return { site, outcome: "authentication_required" }
  }
  const target = button()
  if (!target) return { site, outcome: "authentication_required" }
  const label = target.textContent?.trim() ?? ""
  if (label === "今日已签到") return { site, outcome: "already_checked" }
  if (target.disabled || !/^签到(?:\s|\+|$)/.test(label)) {
    return { site, outcome: "unavailable" }
  }
  target.click()
  return {
    site,
    outcome: (await waitUntil(
      () => button()?.textContent?.trim() === "今日已签到",
    ))
      ? "success"
      : "uncertain",
  }
}

/**
 * The wheel exposes one draw action for all chance types, so require that
 * every available chance is explicitly a daily free chance before clicking.
 */
async function runLuckyGFreeDraw(
  doc: Document,
): Promise<PersonalCheckinResult> {
  const site = PERSONAL_CHECKIN_SITES.LuckyG
  const chance = (label: string): number | null => {
    const node = [...doc.querySelectorAll("div")].find(
      (element) =>
        element.textContent?.trim() === label &&
        element.parentElement?.classList.contains("text-center"),
    )
    const raw = node?.parentElement?.firstElementChild?.textContent?.trim()
    return raw && /^\d+$/.test(raw) ? Number(raw) : null
  }
  const hasChances = () =>
    chance("每日免费次数") !== null &&
    chance("永久次数") !== null &&
    chance("签到次数") !== null
  await waitUntil(hasChances)
  const free = chance("每日免费次数")
  const permanent = chance("永久次数")
  const checkin = chance("签到次数")
  if (free === null || permanent === null || checkin === null) {
    const pathname = doc.location?.pathname ?? ""
    if (/\/(?:login|sign-in)(?:\/|$)/i.test(pathname)) {
      return { site, outcome: "authentication_required" }
    }
    return { site, outcome: "unavailable" }
  }
  if (free === 0) return { site, outcome: "already_checked" }
  // No source selector exists on the draw endpoint. Any non-free chance makes
  // the source of the next draw ambiguous; never risk spending it.
  if (permanent !== 0 || checkin !== 0) {
    return { site, outcome: "unavailable" }
  }
  const button = doc.querySelector<HTMLButtonElement>(
    'button[aria-label="抽一次"]',
  )
  if (!button || button.disabled) return { site, outcome: "unavailable" }
  button.click()
  return {
    site,
    outcome: (await waitUntil(() => {
      const remaining = chance("每日免费次数")
      return remaining !== null && remaining < free
    }))
      ? "success"
      : "uncertain",
  }
}

interface WisArtCheckinResponse {
  daily_checkin?: {
    enabled?: boolean
    eligible?: boolean
    signed_today?: boolean
  }
}

/** Read wis art status. */
async function readWisArtStatus(
  fetcher: typeof fetch,
): Promise<
  | { kind: "ok"; data: WisArtCheckinResponse }
  | { kind: "verification_required" | "authentication_required" }
> {
  const response = await fetcher(WISART_CHECKIN_API_URL, {
    credentials: "include",
  })
  if (
    response.headers.get("cf-mitigated") === "challenge" ||
    (response.status === 403 &&
      response.headers.get("content-type")?.includes("text/html"))
  ) {
    return { kind: "verification_required" }
  }
  if (response.status === 401 || response.status === 403) {
    return { kind: "authentication_required" }
  }
  if (!response.ok) throw new Error(`WisArt status: ${response.status}`)
  const data: unknown = await response.json()
  if (!data || typeof data !== "object") {
    throw new Error("WisArt status is not an object")
  }
  return { kind: "ok", data: data as WisArtCheckinResponse }
}

/** Run wis art checkin. */
async function runWisArtCheckin(
  fetcher: typeof fetch,
): Promise<PersonalCheckinResult> {
  const site = PERSONAL_CHECKIN_SITES.WisArt
  try {
    const before = await readWisArtStatus(fetcher)
    if (before.kind !== "ok") return { site, outcome: before.kind }
    const status = before.data.daily_checkin
    if (!status || typeof status.signed_today !== "boolean") {
      return { site, outcome: "uncertain" }
    }
    if (status.signed_today === true)
      return { site, outcome: "already_checked" }
    if (status.enabled !== true || status.eligible !== true) {
      return { site, outcome: "unavailable" }
    }

    // The site's CheckinCenter calls POST /api/points/checkin only after its
    // GET status reports enabled and not signed today.
    const response = await fetcher(WISART_CHECKIN_API_URL, {
      method: "POST",
      credentials: "include",
    })
    // A challenged or interrupted POST is never replayed. Read back status;
    // otherwise leave the result uncertain for manual reconciliation.
    const readback = await readWisArtStatus(fetcher)
    const after = readback.kind === "ok" ? readback.data.daily_checkin : null
    return {
      site,
      outcome:
        after?.signed_today === true
          ? "success"
          : response.status === 401 &&
              readback.kind === "authentication_required"
            ? "authentication_required"
            : "uncertain",
    }
  } catch {
    return { site, outcome: "uncertain" }
  }
}

interface DdcatWalletStatus {
  data?: {
    policy?: {
      checkedInToday?: boolean
      checkinBonusMicrocredits?: number
    }
  }
}

/** Read ddcat status. */
async function readDdcatStatus(fetcher: typeof fetch): Promise<
  | { kind: "ok"; checkedInToday: boolean; bonus: number }
  | {
      kind: "verification_required" | "authentication_required" | "unavailable"
    }
> {
  const response = await fetcher(
    `${PERSONAL_BROWSER_CHECKIN_SITES.ddcat.origin}/api/wallet?type=all&page=1&pageSize=1`,
    { credentials: "include", cache: "no-store" },
  )
  if (
    response.headers.get("cf-mitigated") === "challenge" ||
    (response.status === 403 &&
      response.headers.get("content-type")?.includes("text/html"))
  )
    return { kind: "verification_required" }
  if (response.status === 401 || response.status === 403)
    return { kind: "authentication_required" }
  if (!response.ok) return { kind: "unavailable" }
  const payload: unknown = await response.json()
  if (!payload || typeof payload !== "object") return { kind: "unavailable" }
  const policy = (payload as DdcatWalletStatus).data?.policy
  if (
    typeof policy?.checkedInToday !== "boolean" ||
    typeof policy.checkinBonusMicrocredits !== "number"
  )
    return { kind: "unavailable" }
  return {
    kind: "ok",
    checkedInToday: policy.checkedInToday,
    bonus: policy.checkinBonusMicrocredits,
  }
}

/** Read the site's policy before using its own free check-in button. */
async function runDdcatCheckin(
  fetcher: typeof fetch,
  doc: Document,
): Promise<PersonalCheckinResult> {
  const site = PERSONAL_CHECKIN_SITES.Ddcat
  try {
    const before = await readDdcatStatus(fetcher)
    if (before.kind !== "ok") return { site, outcome: before.kind }
    if (before.checkedInToday) return { site, outcome: "already_checked" }
    if (before.bonus <= 0) return { site, outcome: "unavailable" }
    const button = await waitUntil(
      () =>
        !!doc.querySelector<HTMLButtonElement>(
          "button.app-workspace-sidebar-checkin-claim",
        ),
    )
    if (!button) return { site, outcome: "unavailable" }
    const target = doc.querySelector<HTMLButtonElement>(
      "button.app-workspace-sidebar-checkin-claim",
    )
    if (!target || target.disabled || !/领取/.test(target.textContent ?? ""))
      return { site, outcome: "unavailable" }
    target.click()
    // The button sends POST /api/wallet/checkin. Never click it again if the
    // result is lost; the independent wallet policy is the source of truth.
    const confirmed = await waitUntil(
      () => !doc.querySelector("button.app-workspace-sidebar-checkin-claim"),
    )
    if (!confirmed) return { site, outcome: "uncertain" }
    const after = await readDdcatStatus(fetcher)
    return {
      site,
      outcome:
        after.kind === "ok" && after.checkedInToday ? "success" : "uncertain",
    }
  } catch {
    return { site, outcome: "uncertain" }
  }
}

/** Runs only the protocol assigned to this exact origin. */
export async function runPersonalSiteCheckin(
  site: PersonalCheckinSite,
  context: {
    origin: string
    document: Document
    fetcher: typeof fetch
    expectedUserId?: string
    expectedUsername?: string
  },
): Promise<PersonalCheckinResult> {
  if (!isAllowedOrigin(site, context.origin)) {
    return { site, outcome: "unavailable" }
  }
  if (
    site === PERSONAL_CHECKIN_SITES.FortyTwo ||
    site === PERSONAL_CHECKIN_SITES.Huan
  ) {
    return runProfileCheckin(site, context.document, context.expectedUserId)
  }
  if (site === PERSONAL_CHECKIN_SITES.Keungliang) {
    return checkKeungliangEligibility(
      context.document,
      context.fetcher,
      context.expectedUsername,
    )
  }
  if (
    site === PERSONAL_CHECKIN_SITES.Ccwu ||
    (site === PERSONAL_CHECKIN_SITES.Windhub && context.expectedUserId)
  ) {
    if (!context.expectedUserId)
      return { site, outcome: "authentication_required" }
    return runClassicNewApiCheckin(
      site,
      context.document,
      context.fetcher,
      context.expectedUserId,
    )
  }
  if (site === PERSONAL_CHECKIN_SITES.WisArt) {
    return await runWisArtCheckin(context.fetcher)
  }
  if (site === PERSONAL_CHECKIN_SITES.Ddcat) {
    return await runDdcatCheckin(context.fetcher, context.document)
  }
  if (site === PERSONAL_CHECKIN_SITES.Wong) {
    const button = () =>
      [...context.document.querySelectorAll<HTMLButtonElement>("button")].find(
        (candidate) =>
          candidate.querySelector("svg.lucide-calendar-check") &&
          ["签到", "已签到"].includes(candidate.textContent?.trim() ?? ""),
      ) ?? null
    return await runButtonCheckin(site, button, {
      checked: "已签到",
      actions: ["签到"],
    })
  }
  if (site === PERSONAL_CHECKIN_SITES.Windhub) {
    // https://windhub.cc/console/personal: the site's own button uses
    // GET /api/user/checkin?month=YYYY-MM and POST /api/user/checkin, then
    // reloads the signed-in status. It supplies its own session headers.
    const button = () =>
      [...context.document.querySelectorAll<HTMLButtonElement>("button")].find(
        (candidate) =>
          ["立即签到", "今日已签到"].includes(
            candidate.textContent?.trim() ?? "",
          ),
      ) ?? null
    return await runButtonCheckin(site, button, {
      checked: "今日已签到",
      actions: ["立即签到"],
    })
  }
  if (site === PERSONAL_CHECKIN_SITES.Pipi) {
    return await runPipiCheckin(context.document)
  }
  if (site === PERSONAL_CHECKIN_SITES.Fengwind) {
    return await runButtonCheckin(
      site,
      () =>
        context.document.querySelector<HTMLButtonElement>(
          '[role="tabpanel"][id$="-content-checkin"] button[data-slot="button"]',
        ),
      { checked: "已签到", actions: ["签到", "立即签到", "今日签到"] },
    )
  }
  if (site === PERSONAL_CHECKIN_SITES.LuckyG) {
    return await runLuckyGFreeDraw(context.document)
  }
  // The native widget often resolves automatically after the iframe loads.
  // Wait for its verified enabled action instead of classifying the initial
  // disabled state as a permanent requirement for manual intervention.
  const findButton = () =>
    getXiaoBaiButton(context.document, context.expectedUserId)
  if (
    !(await waitUntil(() => {
      const button = findButton()
      return (
        !!button &&
        (!button.disabled || button.textContent?.trim() === "今日已签到")
      )
    }, 30_000))
  )
    return { site, outcome: "verification_required" }
  return await runButtonCheckin(site, findButton)
}
