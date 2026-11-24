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
 * `flowrealm-go.authToken`; an explicitly supplied saved token takes precedence.
 */
export function createPageImageRewardContext(
  site: ImageRewardSite,
  request: { accessToken?: string; expectedUserId?: string } = {},
) {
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
    accessToken:
      site === "flowrealm"
        ? request.accessToken ||
          sessionStorage.getItem("flowrealm-go.authToken") ||
          undefined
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
    if (!response.ok)
      throw new Error(
        response.status === 401 || response.status === 403
          ? "authentication_required"
          : "status_unavailable",
      )
    if (!response.headers.get("content-type")?.includes("json"))
      throw new Error("status_unavailable")
    return await response.json()
  }
  const identity = await read(contract.identity)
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
