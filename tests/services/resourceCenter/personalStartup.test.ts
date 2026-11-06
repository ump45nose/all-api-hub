import { beforeEach, describe, expect, it, vi } from "vitest"

import { personalStartup } from "~/services/resourceCenter/personalStartup"

const mocks = vi.hoisted(() => ({
  importImageRewardAccounts: vi.fn(),
  initializeResourceCenter: vi.fn(),
  loggerScopes: [] as string[],
  seedPersonalCheckinSiteAccounts: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("~/services/checkin/imageRewards/accountMigration", () => ({
  importImageRewardAccounts: mocks.importImageRewardAccounts,
}))
vi.mock("~/services/checkin/personalGroup/accountMigration", () => ({
  seedPersonalCheckinSiteAccounts: mocks.seedPersonalCheckinSiteAccounts,
}))
vi.mock("~/services/resourceCenter/background", () => ({
  initializeResourceCenter: mocks.initializeResourceCenter,
}))
vi.mock("~/utils/core/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/utils/core/logger")>()),
  createLogger: (scope: string) => {
    mocks.loggerScopes.push(scope)
    return { debug: vi.fn(), info: vi.fn(), warn: mocks.warn, error: vi.fn() }
  },
}))

describe("personal background startup", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.importImageRewardAccounts.mockResolvedValue(undefined)
    mocks.seedPersonalCheckinSiteAccounts.mockResolvedValue(undefined)
  })

  it("starts the resource center synchronously and returns its initialization", () => {
    const initialization = Promise.resolve()
    mocks.initializeResourceCenter.mockReturnValue(initialization)

    expect(personalStartup.initializeSchedulers()).toBe(initialization)
    expect(mocks.initializeResourceCenter).toHaveBeenCalledTimes(1)
  })

  it("seeds personal check-in accounts before importing image-reward accounts", async () => {
    await expect(personalStartup.migrateAccounts()).resolves.toBeUndefined()

    expect(
      mocks.seedPersonalCheckinSiteAccounts.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.importImageRewardAccounts.mock.invocationCallOrder[0]!)
    expect(mocks.warn).not.toHaveBeenCalled()
  })

  it("logs an image-reward import failure under the service-init scope and continues", async () => {
    const error = new Error("tab unavailable")
    mocks.importImageRewardAccounts.mockRejectedValue(error)

    await expect(personalStartup.migrateAccounts()).resolves.toBeUndefined()

    expect(mocks.loggerScopes).toEqual(["BackgroundServicesInit"])
    expect(mocks.warn).toHaveBeenCalledWith(
      "Personal check-in site account migration failed",
      error,
    )
  })

  it("logs a seeding failure and still imports image-reward accounts", async () => {
    const error = new Error("storage failed")
    mocks.seedPersonalCheckinSiteAccounts.mockRejectedValue(error)

    await expect(personalStartup.migrateAccounts()).resolves.toBeUndefined()

    expect(mocks.warn).toHaveBeenCalledWith(
      "Personal check-in account seeding failed",
      error,
    )
    expect(mocks.importImageRewardAccounts).toHaveBeenCalledTimes(1)
  })
})
