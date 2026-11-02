import { beforeEach, describe, expect, it, vi } from "vitest"

import { AUTO_CHECKIN_METHOD_IDS } from "~/constants/checkIn"
import { SITE_TYPES } from "~/constants/siteType"
import { accountConfigStore } from "~/services/accounts/accountStorage/accountConfigStore"
import {
  createDefaultAccountStorageConfig,
  normalizeSiteAccount,
} from "~/services/accounts/editing/accountDefaults"
import { seedPersonalCheckinSiteAccounts } from "~/services/checkin/personalGroup/accountMigration"
import type { SiteAccount } from "~/types"
import { AuthTypeEnum } from "~/types"

vi.mock("~/services/accounts/accountStorage/accountConfigStore", () => ({
  accountConfigStore: { mutate: vi.fn() },
}))

const oldAccount = (host: string, methodId: string): SiteAccount =>
  normalizeSiteAccount({
    id: host,
    site_name: host,
    site_url: `https://${host}`,
    site_type: SITE_TYPES.NEW_API,
    authType: AuthTypeEnum.AccessToken,
    account_info: { id: "123", access_token: "existing-token" },
    checkIn: {
      automaticExecutionEnabled: true,
      methodKnowledge: { methods: {} },
      selection: { mode: "automatic", methodId },
    },
  } as SiteAccount)

describe("browser check-in account migration", () => {
  const config = createDefaultAccountStorageConfig()
  const state: Record<string, unknown> = {}

  beforeEach(() => {
    config.accounts = []
    for (const key of Object.keys(state)) delete state[key]
    vi.stubGlobal("browser", {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: state[key] })),
          set: vi.fn(async (value: Record<string, unknown>) => {
            Object.assign(state, value)
          }),
        },
      },
    })
    vi.mocked(accountConfigStore.mutate).mockImplementation(
      async (change) => change(config).result,
    )
  })

  it("creates typed check-in accounts and preserves existing API credentials", async () => {
    const wong = oldAccount(
      "wzw.pp.ua",
      AUTO_CHECKIN_METHOD_IDS.NewApiDailyCheckIn,
    )
    const luckyg = oldAccount(
      "luckyg.131518.xyz",
      AUTO_CHECKIN_METHOD_IDS.NewApiDailyCheckIn,
    )
    config.accounts.push(wong, luckyg)

    await seedPersonalCheckinSiteAccounts()
    await seedPersonalCheckinSiteAccounts()

    expect(config.accounts).toHaveLength(9)
    expect(accountConfigStore.mutate).toHaveBeenCalledTimes(1)
    expect(wong.site_type).toBe(SITE_TYPES.WONG_GONGYI)
    expect(wong.checkIn.selection.methodId).toBe(
      AUTO_CHECKIN_METHOD_IDS.WongGongyiDailyCheckIn,
    )
    expect(wong.account_info.access_token).toBe("existing-token")
    expect(luckyg.checkIn.automaticExecutionEnabled).toBe(false)

    const browserAccount = config.accounts.find(
      (account) => account.site_type === SITE_TYPES.PIPI,
    )!
    expect(browserAccount.authType).toBe(AuthTypeEnum.None)
    expect(browserAccount.checkIn.selection.methodId).toBe(
      AUTO_CHECKIN_METHOD_IDS.PipiBrowserCheckIn,
    )
    expect(browserAccount.excludeFromTotalBalance).toBe(true)
    expect(
      config.accounts.find(
        (account) => account.site_type === SITE_TYPES.WINDHUB,
      )?.checkIn.selection.methodId,
    ).toBe(AUTO_CHECKIN_METHOD_IDS.WindhubBrowserCheckIn)
    expect(
      config.accounts.find((account) => account.site_type === SITE_TYPES.DDCAT)
        ?.checkIn.selection.methodId,
    ).toBe(AUTO_CHECKIN_METHOD_IDS.DdcatBrowserCheckIn)
  })

  it("adds only new site accounts to an already migrated installation", async () => {
    state.personalCheckinSiteAccountsSeededV1 = true
    await seedPersonalCheckinSiteAccounts()
    expect(config.accounts.map((account) => account.site_type)).toEqual([
      SITE_TYPES.WINDHUB,
      SITE_TYPES.DDCAT,
    ])
    expect(state.windhubCheckinAccountSeededV1).toBe(true)
    expect(state.ddcatCheckinAccountSeededV1).toBe(true)
  })
})
