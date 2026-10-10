/** Browser-session check-ins for the user's independently hosted sites. */
export const PERSONAL_CHECKIN_SITES = {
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
  | "authentication_required"
  | "unavailable"
  | "uncertain"

export interface PersonalCheckinResult {
  site: PersonalCheckinSite
  outcome: PersonalCheckinOutcome
}

const SITE_ORIGINS: Record<PersonalCheckinSite, string> = {
  wong: "https://wzw.pp.ua",
  windhub: "https://windhub.cc",
  wisart: "https://wisart.kuaileshifu.com",
  pipi: "https://img.pipiwangcom.com",
  xiaobai: "https://token.dialoguedui.com",
  fengwind: "https://api-welfalre.fengwind.com",
  luckyg: "https://luckyg.131518.xyz",
  ddcat: "https://ddcat.pronhubcn.com",
}

export const PERSONAL_CHECKIN_PAGES: Record<PersonalCheckinSite, string> = {
  wong: `${SITE_ORIGINS.wong}/console/topup`,
  windhub: `${SITE_ORIGINS.windhub}/console/personal`,
  wisart: `${SITE_ORIGINS.wisart}/#/checkin`,
  pipi: `${SITE_ORIGINS.pipi}/`,
  xiaobai: `${SITE_ORIGINS.xiaobai}/custom/checkin_bonus_user`,
  fengwind: `${SITE_ORIGINS.fengwind}/`,
  luckyg: `${SITE_ORIGINS.luckyg}/lottery`,
  ddcat: `${SITE_ORIGINS.ddcat}/`,
}

/** Is personal checkin site. */
export function isPersonalCheckinSite(
  value: unknown,
): value is PersonalCheckinSite {
  return typeof value === "string" && Object.hasOwn(SITE_ORIGINS, value)
}

/** Is allowed origin. */
function isAllowedOrigin(site: PersonalCheckinSite, origin: string): boolean {
  return origin === SITE_ORIGINS[site]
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
function getXiaoBaiButton(doc: Document): HTMLButtonElement | null {
  const frame = [
    ...doc.querySelectorAll<HTMLIFrameElement>("iframe[src]"),
  ].find((candidate) => {
    try {
      const url = new URL(
        candidate.getAttribute("src") ?? "",
        SITE_ORIGINS.xiaobai,
      )
      return url.origin === SITE_ORIGINS.xiaobai && url.pathname === "/checkin/"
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
  const free = chance("每日免费次数")
  const permanent = chance("永久次数")
  const checkin = chance("签到次数")
  if (free === null || permanent === null || checkin === null) {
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
  const response = await fetcher(`${SITE_ORIGINS.wisart}/api/points/checkin`, {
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
    const response = await fetcher(
      `${SITE_ORIGINS.wisart}/api/points/checkin`,
      {
        method: "POST",
        credentials: "include",
      },
    )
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
    `${SITE_ORIGINS.ddcat}/api/wallet?type=all&page=1&pageSize=1`,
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
  },
): Promise<PersonalCheckinResult> {
  if (!isAllowedOrigin(site, context.origin)) {
    return { site, outcome: "unavailable" }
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
  return await runButtonCheckin(site, () => getXiaoBaiButton(context.document))
}
