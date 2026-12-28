import { Storage } from "@plasmohq/storage"

import { RuntimeActionIds } from "~/constants/runtimeActions"
import { accountQueries } from "~/services/accounts/accountStorage/accountQueries"
import { refreshStoredAccount } from "~/services/accounts/refresh/refreshStoredAccount"
import type { SiteAccount } from "~/types"
import type { ApiCredentialProfilesConfig } from "~/types/apiCredentialProfiles"
import { clearAlarm, onAlarm } from "~/utils/browser/alarms"
import { getExtensionURL } from "~/utils/browser/runtime"
import { onRuntimeMessage } from "~/utils/browser/runtimeMessages"
import { createLogger } from "~/utils/core/logger"

import {
  CENTER_DELIVERY_ALARM,
  deliverCenterOutbox,
  ensureCenterDeliveryAlarm,
  readCenterOutbox,
  type CenterConfig,
} from "./outbox"

const INVENTORY_STATE_KEY = "arc-inventory-v2"
const KEY_SCAN_INTERVAL_MS = 6 * 60 * 60 * 1000
const storage = new Storage({ area: "local" })
const logger = createLogger("ResourceCenter")

type InventoryState = {
  deviceId: string
  credentialOrigin?: string
  attempted: Record<string, number>
  profileDigests?: Record<string, string>
}
type ProviderKey = {
  id?: string | number
  name?: string
  key?: string
  user_id?: string | number
  status?: string | number
}
type CenterCredential = {
  id: string
  name: string
  baseUrl: string
  protocol: string
  key: string
  enabled: boolean
  headers?: Record<string, string>
  models: string[]
  secretState: "present"
}

const KEY_SITE_TYPES = new Set(["new-api", "sub2api", "wong-gongyi"])
let syncing: Promise<void> | undefined

/** Accepts web endpoints without embedded credentials. */
function webUrl(value: string | undefined): URL | undefined {
  try {
    const url = new URL(value ?? "")
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
    )
      return url
  } catch {
    // Older imported rows can carry invalid URLs.
  }
  return undefined
}

/** Delivers to the currently configured center without following redirects. */
async function send(
  config: CenterConfig,
  route: "inventory" | "credentials",
  data: unknown,
) {
  const current = (await readCenterOutbox()).config
  if (
    !current.enabled ||
    current.url !== config.url ||
    current.token !== config.token
  )
    throw new Error("Resource Center destination changed")

  const baseUrl = config.url.replace(/\/+$/, "")
  const response = await fetch(baseUrl + "/api/v2/ingest/" + route, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  })
  if (!response.ok)
    throw new Error(`Resource Center ${route} HTTP ${response.status}`)
}

/** Projects account details without including a provider session or key. */
function inventory(account: SiteAccount) {
  const checkin = account.checkIn?.customCheckIn
  const checkinUrl = webUrl(checkin?.url)?.href
  return {
    id: account.id,
    name: account.site_name,
    site: {
      name: account.site_name,
      url: account.site_url,
      ...(checkinUrl ? { checkinUrl } : {}),
    },
    observedAt: new Date(
      account.last_sync_time || account.updated_at || Date.now(),
    ).toISOString(),
    balance: Number.isFinite(account.account_info.quota)
      ? account.account_info.quota
      : null,
    unit: "quota",
    enabled: !account.disabled,
    siteType: account.site_type,
    checkin: {
      enabled: !!account.checkIn?.automaticExecutionEnabled,
      ...(checkinUrl ? { customUrl: checkinUrl } : {}),
      ...(typeof checkin?.isCheckedInToday === "boolean"
        ? { isCheckedInToday: checkin.isCheckedInToday }
        : {}),
      ...(checkin?.lastCheckInDate
        ? { lastCheckInDate: checkin.lastCheckInDate }
        : {}),
    },
  }
}

const isVisibleKey = (value: string | undefined): value is string =>
  !!value && !/[*•●…]/.test(value)

/** Reads existing API keys after the provider confirms the saved account ID. */
async function readExistingKeys(
  account: SiteAccount,
  allowRefresh = true,
): Promise<CenterCredential[]> {
  const base = webUrl(account.site_url)
  const { access_token: token, id } = account.account_info
  if (!base || !token || !id) return []

  const headers = {
    Authorization: `Bearer ${token}`,
    "New-Api-User": String(id),
  }
  const isSub2 = account.site_type === "sub2api"
  /** Keeps the provider credential on its original origin. */
  async function request<T>(path: string, method = "GET") {
    const response = await fetch(new URL(path, base), {
      method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) throw new Error(`Provider HTTP ${response.status}`)
    return (await response.json()) as { success?: boolean; data?: T }
  }

  let identity
  try {
    identity = await request<{ id: string | number }>(
      isSub2 ? "/api/v1/auth/me" : "/api/user/self",
    )
  } catch (error) {
    if (
      isSub2 &&
      allowRefresh &&
      account.sub2apiAuth?.refreshToken &&
      error instanceof Error &&
      error.message === "Provider HTTP 401"
    ) {
      await refreshStoredAccount(account.id, true)
      const refreshed = await accountQueries.getAccountById(account.id)
      if (refreshed && refreshed.account_info.access_token !== token) {
        return readExistingKeys(refreshed, false)
      }
    }
    throw error
  }
  if (
    (!isSub2 && !identity.success) ||
    String(identity.data?.id) !== String(id)
  )
    throw new Error("Provider identity mismatch")

  const listed = await request<ProviderKey[] | { items?: ProviderKey[] }>(
    isSub2 ? "/api/v1/keys?page=1&page_size=100" : "/api/token/?p=1&size=100",
  )
  const items = Array.isArray(listed.data) ? listed.data : listed.data?.items
  if ((!isSub2 && !listed.success) || !Array.isArray(items))
    throw new Error("Provider token list unavailable")

  const credentials: CenterCredential[] = []
  for (const item of items.slice(0, 100)) {
    if (
      item.id == null ||
      (isSub2 && item.user_id != null && String(item.user_id) !== String(id))
    )
      continue
    let key = typeof item.key === "string" ? item.key : undefined
    if (!isVisibleKey(key)) {
      const keyId = encodeURIComponent(item.id)
      try {
        const revealed = await request<ProviderKey>(
          isSub2 ? `/api/v1/keys/${keyId}` : `/api/token/${keyId}/key`,
          isSub2 || account.site_type === "wong-gongyi" ? "GET" : "POST",
        )
        key = isSub2 || revealed.success ? revealed.data?.key : undefined
      } catch {
        continue
      }
    }
    if (typeof key !== "string" || !isVisibleKey(key)) continue
    credentials.push({
      id: String(item.id),
      name: item.name || "key",
      baseUrl: base.href,
      protocol: "OpenAI",
      key,
      enabled: item.status === 1 || item.status === "active",
      models: [],
      secretState: "present",
    })
  }
  return credentials
}

/** Syncs inventory and scans existing keys only for a build-authorized center. */
async function syncInventory() {
  const { config } = await readCenterOutbox()
  if (!config.enabled || !config.token) return
  const center = webUrl(config.url)
  if (!center) throw new Error("Invalid Resource Center address")

  const accounts = await accountQueries.getAllAccountsOrThrow()
  const state = (await storage.get<InventoryState>(INVENTORY_STATE_KEY)) ?? {
    deviceId: crypto.randomUUID(),
    attempted: {},
  }
  const profiles =
    (await storage.get<ApiCredentialProfilesConfig>("api_credential_profiles"))
      ?.profiles ?? []
  const validProfiles = profiles.filter(
    (profile) => webUrl(profile.baseUrl) && profile.apiKey,
  )
  const occurredAt = new Date().toISOString()
  const profileAccounts = validProfiles.map((profile) => ({
    id: `credential-profile:${profile.id}`,
    name: profile.name,
    site: { name: profile.name, url: profile.baseUrl },
    observedAt: new Date(profile.updatedAt || Date.now()).toISOString(),
    balance: null,
    unit: "quota",
    enabled: true,
    siteType: "credential-profile",
    checkin: { enabled: false },
  }))
  await send(config, "inventory", {
    eventId: `inventory:${crypto.randomUUID()}`,
    occurredAt,
    deviceId: state.deviceId,
    accounts: [...accounts.map(inventory), ...profileAccounts],
    removedAccountIds: [],
  })
  if (
    center.origin !==
    import.meta.env.VITE_PUBLIC_RESOURCE_CENTER_CREDENTIAL_ORIGIN?.trim()
  ) {
    await storage.set(INVENTORY_STATE_KEY, state)
    return
  }

  if (state.credentialOrigin !== center.origin) {
    state.credentialOrigin = center.origin
    state.attempted = {}
    state.profileDigests = {}
  }
  const digests = (state.profileDigests ??= {})
  for (const profile of validProfiles) {
    const input = [
      profile.name,
      profile.baseUrl,
      profile.apiType,
      profile.apiKey,
      profile.requestHeaders,
    ]
    const bytes = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(input)),
    )
    const digest = Array.from(new Uint8Array(bytes), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("")
    if (digests[profile.id] === digest) continue
    const protocol = profile.apiType === "anthropic" ? "Anthropic" : "OpenAI"
    const credential: CenterCredential = {
      id: profile.id,
      name: profile.name,
      baseUrl: profile.baseUrl,
      protocol,
      key: profile.apiKey,
      ...(profile.requestHeaders ? { headers: profile.requestHeaders } : {}),
      enabled: true,
      models: [],
      secretState: "present",
    }
    await send(config, "credentials", {
      eventId: `profile:${crypto.randomUUID()}`,
      occurredAt,
      accountId: `credential-profile:${profile.id}`,
      complete: false,
      credentials: [credential],
    })
    digests[profile.id] = digest
    await storage.set(INVENTORY_STATE_KEY, state)
  }

  const due = accounts
    .filter(
      (account) =>
        !account.disabled &&
        KEY_SITE_TYPES.has(account.site_type) &&
        Date.now() - (state.attempted[account.id] ?? 0) > KEY_SCAN_INTERVAL_MS,
    )
    .slice(0, 5)
  for (const account of due) {
    let credentials: CenterCredential[] = []
    try {
      credentials = await readExistingKeys(account)
    } catch {
      // Leave previously synced keys intact if the provider is unavailable.
    }
    if (credentials.length) {
      await send(config, "credentials", {
        eventId: `credentials:${crypto.randomUUID()}`,
        occurredAt: new Date().toISOString(),
        accountId: account.id,
        complete: false,
        credentials,
      })
    }
    state.attempted[account.id] = Date.now()
    await storage.set(INVENTORY_STATE_KEY, state)
  }
  await storage.set(INVENTORY_STATE_KEY, state)
}

/** Concurrent requests share the current inventory transfer. */
function syncResourceCenterV2() {
  return (syncing ??= syncInventory().finally(() => {
    syncing = undefined
  }))
}

/** Waits for both delivery paths before acknowledging a manual sync. */
async function syncCenter() {
  await Promise.all([syncResourceCenterV2(), deliverCenterOutbox()])
  return !(await readCenterOutbox()).error
}

/** Registers wake-up delivery before reading configured account observations. */
export async function initializeResourceCenter() {
  onRuntimeMessage((message, sender, respond) => {
    if (
      message?.action !== RuntimeActionIds.ResourceCenterSyncNow ||
      !sender.url?.startsWith(getExtensionURL(""))
    )
      return
    void syncCenter().then(
      (ok) => respond({ ok }),
      (error) =>
        respond({
          ok: false,
          error:
            error instanceof Error &&
            /^Resource Center (inventory|credentials) HTTP \d{3}$/.test(
              error.message,
            )
              ? error.message
              : "Resource Center sync failed",
        }),
    )
    return true
  })
  onAlarm(async (info) => {
    if (info.name === CENTER_DELIVERY_ALARM) {
      await syncCenter().catch(() =>
        logger.warn("Resource Center delivery failed"),
      )
    }
  })

  // The former dedicated inventory alarm used this name. State keeps the same key.
  await clearAlarm(INVENTORY_STATE_KEY)
  if (!(await readCenterOutbox()).config.enabled) return
  await ensureCenterDeliveryAlarm()
  await syncCenter().catch(() => logger.warn("Resource Center delivery failed"))
}
