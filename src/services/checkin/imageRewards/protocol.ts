import {
  IMAGE_PLAYGROUND_REWARD_SITE,
  PERSONAL_IMAGE_REWARD_SITES,
} from "~/services/personalSites/sites"

const { songbey, flowrealm, lupi } = PERSONAL_IMAGE_REWARD_SITES

/**
 * Deployed console contracts verified 2026-10-10:
 * draw.songbey.com/js/studio.js?v=20261005d1 uses /auth/status and POST /api/checkin;
 * images.aihappy.indevs.in/assets/UserQuotaBar-oYBi44lh.js uses bearer + console header;
 * image.mlgb7.com/assets/siteUsers-DoS3ljbF.js uses /api/me and POST /api/me/checkin.
 * Their native rewards are points/daily quota, not USD or API balance.
 */
export const IMAGE_REWARD_SITES = {
  songbey: {
    origin: songbey.origin,
    page: songbey.checkInPath,
    identity: "/auth/status",
    status: "/auth/status",
    claim: "/api/checkin",
  },
  flowrealm: {
    origin: flowrealm.origin,
    page: flowrealm.checkInPath,
    identity: "/auth/status",
    status: "/api/me/checkin",
    claim: "/api/me/checkin",
  },
  lupi: {
    origin: lupi.origin,
    page: lupi.checkInPath,
    identity: "/api/me",
    status: "/api/me",
    claim: "/api/me/checkin",
  },
  imagePlayground: {
    origin: IMAGE_PLAYGROUND_REWARD_SITE.origin,
    page: IMAGE_PLAYGROUND_REWARD_SITE.checkInPath,
    identity: "/api/status",
    status: "/api/status",
    claim: "/api/users/me/daily-checkin",
  },
} as const

export type ImageRewardSite = keyof typeof IMAGE_REWARD_SITES
export type ImageRewardSession = {
  userId: string
  username: string
  accessToken?: string
}
export type ImageRewardObservation = ImageRewardSession & {
  checked: boolean
  enabled: boolean
}

/** Is image reward site. */
export function isImageRewardSite(value: unknown): value is ImageRewardSite {
  return typeof value === "string" && Object.hasOwn(IMAGE_REWARD_SITES, value)
}

/**
 * Reads with the current page's own session. FlowRealm keeps its bearer in
 * `flowrealm-go.authToken`. Its page token is the live credential the site is
 * currently minting, so it is tried first. Without one, the account's saved
 * token is used directly; with both, the saved token stays a one-shot read-only
 * fallback in case the page token is the stale half.
 */
export function createPageImageRewardContext(
  site: ImageRewardSite,
  request: { accessToken?: string; expectedUserId?: string } = {},
) {
  const pageAccessToken =
    site === "flowrealm"
      ? sessionStorage.getItem("flowrealm-go.authToken") || undefined
      : undefined
  const savedAccessToken =
    site === "flowrealm" ? request.accessToken : undefined
  return {
    origin: location.origin,
    fetcher: (input: RequestInfo | URL, init?: RequestInit) =>
      fetch(input, init),
    imagePlaygroundSession:
      site === "imagePlayground" &&
      location.origin === IMAGE_PLAYGROUND_REWARD_SITE.origin
        ? sessionStorage.getItem("ip_token") ||
          localStorage.getItem("ip_token") ||
          undefined
        : undefined,
    accessToken: pageAccessToken ?? savedAccessToken,
    fallbackAccessToken:
      pageAccessToken && savedAccessToken !== pageAccessToken
        ? savedAccessToken
        : undefined,
    expectedUserId: request.expectedUserId,
  }
}

/** No recovery, token refresh, credential creation, or mutation in status reads. */
export async function inspectImageReward(
  site: ImageRewardSite,
  context: {
    origin: string
    fetcher: typeof fetch
    accessToken?: string
    /** Read-only alternative for a page that no longer holds its own token. */
    fallbackAccessToken?: string
    imagePlaygroundSession?: string
    expectedUserId?: string
    signal?: AbortSignal
  },
): Promise<ImageRewardObservation> {
  const contract = IMAGE_REWARD_SITES[site]
  if (context.origin !== contract.origin) throw new Error("origin_mismatch")
  const headers: Record<string, string> = { Accept: "application/json" }
  if (site === "flowrealm") {
    headers["X-FlowRealm-Console"] = "1"
    if (context.accessToken)
      headers.Authorization = `Bearer ${context.accessToken}`
  }
  if (site === "imagePlayground") {
    if (!context.imagePlaygroundSession)
      throw new Error("authentication_required")
    headers.Authorization = `Bearer ${context.imagePlaygroundSession}`
  }
  const read = async (path: string) => {
    const response = await context.fetcher(`${contract.origin}${path}`, {
      method: "GET",
      credentials: "include",
      cache: "no-store",
      headers,
      signal: context.signal
        ? AbortSignal.any([context.signal, AbortSignal.timeout(8_000)])
        : AbortSignal.timeout(8_000),
      redirect: "error",
    })
    if (!response.ok) {
      if (
        response.status === 403 &&
        response.headers.get("content-type")?.includes("text/html")
      ) {
        // Cloudflare's WAF block is an HTML 403 that can occur before the app
        // runs, even with a signed-in token in storage. Keep it distinct from
        // a rejected session so scheduled runs retry instead of asking to log
        // in again. Read only the bounded error page, never a successful body.
        const blockText = await response
          .clone()
          .text()
          .catch(() => "")
        if (
          /Sorry, you have been blocked|Attention Required!\s*\|\s*Cloudflare|You are unable to access/i.test(
            blockText.slice(0, 20_000),
          )
        )
          throw new Error("source_blocked")
      }
      throw new Error(
        response.status === 401 || response.status === 403
          ? "authentication_required"
          : "status_unavailable",
      )
    }
    if (!response.headers.get("content-type")?.includes("json"))
      throw new Error("status_unavailable")
    return await response.json()
  }
  /** FlowRealm answers 200 for a retired bearer, so its own flag is the proof. */
  const isAuthenticated = (value: any) =>
    site !== "flowrealm" ||
    (value?.authenticated === true && value?.auth_type === "user")
  let identity: any
  try {
    identity = await read(contract.identity)
  } catch (error) {
    identity = { __readError: error }
  }
  if (
    site === "flowrealm" &&
    (identity.__readError !== undefined || !isAuthenticated(identity)) &&
    context.fallbackAccessToken &&
    context.fallbackAccessToken !== context.accessToken
  ) {
    // FlowRealm mints a fresh bearer per page session. A saved token the
    // deployment has since retired must not hide the page's live session, and a
    // page without one must not hide a saved token that still works. Exactly one
    // read-only retry decides which credential is live.
    const fallback = context.fallbackAccessToken
    headers.Authorization = `Bearer ${fallback}`
    identity = await read(contract.identity)
    if (isAuthenticated(identity)) {
      // The claim must use the credential this read proved works.
      context.accessToken = fallback
    }
  } else if (identity.__readError !== undefined) {
    throw identity.__readError
  }
  delete context.fallbackAccessToken
  const subject =
    site === "imagePlayground"
      ? { id: identity.user_id, name: identity.identity }
      : site === "lupi"
        ? identity
        : identity.subject
  if (
    ((site === "songbey" || site === "flowrealm") &&
      identity.authenticated !== true) ||
    !(
      (typeof subject?.id === "string" && subject.id.trim().length > 0) ||
      (typeof subject?.id === "number" &&
        Number.isSafeInteger(subject.id) &&
        subject.id > 0)
    ) ||
    (site === "flowrealm" && identity.auth_type !== "user")
  )
    throw new Error("authentication_required")
  const userId = String(subject.id)
  if (context.expectedUserId && userId !== context.expectedUserId)
    throw new Error("identity_mismatch")
  const status =
    contract.status === contract.identity
      ? identity
      : await read(contract.status)
  const checked =
    site === "imagePlayground"
      ? status.user_daily_checkin_completed
      : site === "songbey"
        ? status.checkin?.checked_in_today
        : site === "flowrealm"
          ? status.checked_in
          : status.checked_in_today
  const enabled =
    site === "songbey"
      ? status.checkin?.enabled
      : site === "lupi"
        ? status.enabled
        : true
  if (typeof checked !== "boolean" || typeof enabled !== "boolean")
    throw new Error("status_unavailable")
  return {
    userId,
    username: String(subject.username ?? subject.name ?? ""),
    checked,
    enabled,
  }
}

/** One mutation maximum, followed by independent account-bound readback. */
export async function claimImageReward(
  site: ImageRewardSite,
  context: Parameters<typeof inspectImageReward>[1],
): Promise<"success" | "already_checked" | "unavailable" | "uncertain"> {
  if (!context.expectedUserId) throw new Error("identity_mismatch")
  const before = await inspectImageReward(site, context)
  if (before.checked) return "already_checked"
  if (!before.enabled) return "unavailable"
  if (context.signal?.aborted) throw new Error("status_unavailable")
  const contract = IMAGE_REWARD_SITES[site]
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  }
  if (site === "flowrealm") {
    headers["X-FlowRealm-Console"] = "1"
    if (context.accessToken)
      headers.Authorization = `Bearer ${context.accessToken}`
  }
  if (site === "imagePlayground" && context.imagePlaygroundSession)
    headers.Authorization = `Bearer ${context.imagePlaygroundSession}`
  try {
    // Site frontends use these POSTs for the free daily reward. Never use
    // generation, payment, recharge, redemption or key endpoints here.
    await context.fetcher(`${contract.origin}${contract.claim}`, {
      method: "POST",
      credentials: "include",
      headers,
      ...(site === "flowrealm" ? { body: "{}" } : {}),
      signal: context.signal
        ? AbortSignal.any([context.signal, AbortSignal.timeout(8_000)])
        : AbortSignal.timeout(8_000),
      redirect: "error",
    })
  } catch {
    // Lost acknowledgements are reconciled by GET, never by replaying POST.
  }
  try {
    const after = await inspectImageReward(site, context)
    return after.checked ? "success" : "uncertain"
  } catch {
    return "uncertain"
  }
}
