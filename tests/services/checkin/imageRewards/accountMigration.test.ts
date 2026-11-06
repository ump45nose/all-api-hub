import { beforeEach, describe, expect, it, vi } from "vitest"

import { RuntimeActionIds } from "~/constants/runtimeActions"
import { accountConfigStore } from "~/services/accounts/accountStorage/accountConfigStore"
import {
  createDefaultAccountStorageConfig,
  normalizeSiteAccount,
} from "~/services/accounts/editing/accountDefaults"
import { importImageRewardAccounts } from "~/services/checkin/imageRewards/accountMigration"
import { ensureImageRewardReceiver } from "~/services/checkin/imageRewards/provider"
import { findImageRewardTab } from "~/services/checkin/imageRewards/readSession"
import { AuthTypeEnum } from "~/types"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"

vi.mock("~/services/accounts/accountStorage/accountConfigStore", () => ({
  accountConfigStore: { mutate: vi.fn() },
}))
vi.mock("~/services/checkin/imageRewards/provider", () => ({
  ensureImageRewardReceiver: vi.fn(),
}))
vi.mock("~/services/checkin/imageRewards/readSession", () => ({
  findImageRewardTab: vi.fn(),
}))
vi.mock("~/utils/browser/runtimeMessages", () => ({
  sendTabMessageWithRetry: vi.fn(),
}))
const config = createDefaultAccountStorageConfig()
const state: Record<string, unknown> = {}
beforeEach(() => {
  vi.clearAllMocks()
  config.accounts = []
  for (const k of Object.keys(state)) delete state[k]
  vi.stubGlobal("browser", {
    storage: {
      local: {
        get: vi.fn(async (k: string) => ({ [k]: state[k] })),
        set: vi.fn(async (value: Record<string, unknown>) => {
          Object.assign(state, value)
        }),
      },
    },
  })
  vi.mocked(accountConfigStore.mutate).mockImplementation(
    async (change) => change(config).result,
  )
  vi.mocked(findImageRewardTab).mockResolvedValue({ id: 1 } as browser.tabs.Tab)
  vi.mocked(ensureImageRewardReceiver).mockResolvedValue(undefined)
  vi.mocked(sendTabMessageWithRetry).mockImplementation(
    async (_id, request) => ({
      success: true,
      observation: {
        userId: "user-1",
        username: "test",
        checked: true,
        enabled: true,
      },
      accessToken:
        (request as { site: string }).site === "flowrealm"
          ? "test-only-token"
          : undefined,
    }),
  )
})
describe("authorized image reward import", () => {
  it("imports three typed scheduler accounts once, without invoking claim", async () => {
    await importImageRewardAccounts()
    await importImageRewardAccounts()
    expect(config.accounts.map((a) => a.site_type)).toEqual([
      "songbey",
      "flowrealm",
      "lupi",
    ])
    expect(
      config.accounts.every(
        (a) =>
          a.account_info.id === "user-1" &&
          a.excludeFromTotalBalance &&
          a.excludeFromTodayIncome &&
          a.checkIn.automaticExecutionEnabled,
      ),
    ).toBe(true)
    expect(config.accounts[1]!.authType).toBe(AuthTypeEnum.AccessToken)
    expect(config.accounts[1]!.account_info.access_token).toBe(
      "test-only-token",
    )
    expect(config.accounts[0]!.account_info.access_token).toBe("")
    expect(sendTabMessageWithRetry).toHaveBeenCalledTimes(3)
    expect(
      vi
        .mocked(sendTabMessageWithRetry)
        .mock.calls.every(
          ([, request]) =>
            (request as { action: string }).action ===
            RuntimeActionIds.ContentImportImageRewardSession,
        ),
    ).toBe(true)
  })
  it("preserves existing accounts, preferences, notes and credentials", async () => {
    const existing = normalizeSiteAccount({
      site_type: "songbey",
      site_url: "https://draw.songbey.com",
      notes: "keep",
      account_info: { id: "other-user", access_token: "keep" },
      checkIn: { automaticExecutionEnabled: false },
    } as never)
    config.accounts.push(existing)
    const before = structuredClone(existing)
    await importImageRewardAccounts()
    expect(config.accounts[0]).toEqual(before)
    expect(config.accounts).toHaveLength(3)
  })
  it("does not mark partial imports complete; retries missing sessions later", async () => {
    vi.mocked(findImageRewardTab).mockResolvedValueOnce(undefined)
    await importImageRewardAccounts()
    expect(config.accounts).toHaveLength(2)
    expect(state.imageRewardAccountsImportedV1).not.toBe(true)
    await importImageRewardAccounts()
    expect(config.accounts).toHaveLength(3)
    expect(state.imageRewardAccountsImportedV1).toBe(true)
  })
  it("does not create a FlowRealm record without its actual session credential", async () => {
    vi.mocked(sendTabMessageWithRetry).mockResolvedValue({
      success: true,
      observation: {
        userId: "user-1",
        username: "test",
        checked: true,
        enabled: true,
      },
    })
    await importImageRewardAccounts()
    expect(config.accounts.map((a) => a.site_type)).toEqual(["songbey", "lupi"])
    expect(state.imageRewardAccountsImportedV1).not.toBe(true)
  })
  it("does not write account storage after a failed initial storage read", async () => {
    vi.mocked(browser.storage.local.get).mockRejectedValue(
      new Error("storage unavailable"),
    )
    await expect(importImageRewardAccounts()).rejects.toThrow(
      "storage unavailable",
    )
    expect(accountConfigStore.mutate).not.toHaveBeenCalled()
  })
})
