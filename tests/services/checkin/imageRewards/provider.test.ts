import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES,
  CHECK_IN_METHOD_DETECTION_OUTCOMES,
} from "~/constants/checkIn"
import { RuntimeActionIds } from "~/constants/runtimeActions"
import { accountConfigStore } from "~/services/accounts/accountStorage/accountConfigStore"
import { executeSelectedCheckIn } from "~/services/checkin/autoCheckin/methods"
import { prepareNewApiBrowserPage } from "~/services/checkin/autoCheckin/providers/newApiBrowserSession"
import {
  createImageRewardProvider,
  ensureImageRewardReceiver,
} from "~/services/checkin/imageRewards/provider"
import { readImageRewardSession } from "~/services/checkin/imageRewards/readSession"
import { PROTECTION_BYPASS_USER_COMMANDS } from "~/services/protectionBypass/contracts"
import { TEMP_WINDOW_REQUEST_SOURCES } from "~/types/tempWindowFetch"
import { sendTabMessageWithRetry } from "~/utils/browser/runtimeMessages"
import { getAllTabs, getTab, reloadTab } from "~/utils/browser/tabs"
import { userCommandExecution } from "~~/tests/services/protectionBypass/fixtures"
import { createAutoCheckinMutationLifecycle } from "~~/tests/test-utils/autoCheckin"
import { buildSiteAccount } from "~~/tests/test-utils/factories"

vi.mock("~/utils/browser/tabs", () => ({
  getAllTabs: vi.fn(),
  getTab: vi.fn(),
  reloadTab: vi.fn(),
}))
vi.mock("~/utils/browser/runtimeMessages", () => ({
  sendTabMessageWithRetry: vi.fn(),
}))
vi.mock(
  "~/services/checkin/autoCheckin/providers/newApiBrowserSession",
  () => ({ prepareNewApiBrowserPage: vi.fn() }),
)
vi.mock("~/services/checkin/imageRewards/readSession", async (original) => ({
  ...(await original<
    typeof import("~/services/checkin/imageRewards/readSession")
  >()),
  readImageRewardSession: vi.fn(),
}))
vi.mock("~/services/accounts/accountStorage/accountConfigStore", () => ({
  accountConfigStore: { mutate: vi.fn() },
}))
const release = vi.fn().mockResolvedValue(undefined)
const account = () =>
  buildSiteAccount({
    site_type: "songbey",
    site_url: "https://draw.songbey.com",
    account_info: {
      ...buildSiteAccount().account_info,
      id: "user-1",
      access_token: "",
      username: "test",
    },
    checkIn: {
      automaticExecutionEnabled: true,
      selection: { mode: "manual", methodId: "songbey:browser-checkin" },
      methodKnowledge: {
        methods: {
          "songbey:browser-checkin": {
            detection: {
              outcome: CHECK_IN_METHOD_DETECTION_OUTCOMES.Matched,
              evidence: {
                source: CHECK_IN_METHOD_DETECTION_EVIDENCE_SOURCES.Probe,
                observedAt: Date.now(),
              },
            },
          },
        },
      },
    },
  })
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getAllTabs).mockResolvedValue([
    { id: 1, url: "https://draw.songbey.com/", incognito: false },
  ] as browser.tabs.Tab[])
  vi.mocked(prepareNewApiBrowserPage).mockResolvedValue({ release })
  vi.mocked(sendTabMessageWithRetry).mockResolvedValue({
    ready: true,
    protocolVersion: 1,
  })
  vi.mocked(readImageRewardSession).mockResolvedValue({
    userId: "user-1",
    username: "test",
    checked: true,
    enabled: true,
  })
})
describe("scheduler image reward provider", () => {
  it("prepares and releases a page even when status says already checked", async () => {
    const result = await executeSelectedCheckIn({
      account: account(),
      globalAutomaticExecutionEnabled: true,
      context: {
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Background,
        protectionBypassExecution: userCommandExecution(
          PROTECTION_BYPASS_USER_COMMANDS.ManualCheckin,
        ),
      },
    })
    expect(result).toMatchObject({ kind: "skipped", reason: "already_checked" })
    expect(prepareNewApiBrowserPage).toHaveBeenCalledWith(
      "https://draw.songbey.com/",
    )
    expect(release).toHaveBeenCalledOnce()
    expect(sendTabMessageWithRetry).not.toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        action: RuntimeActionIds.ContentClaimImageReward,
      }),
      expect.anything(),
    )
  })
  it("blocks an unknown status before dispatch and releases its page", async () => {
    vi.mocked(readImageRewardSession).mockRejectedValue(
      new Error("status_unavailable"),
    )
    const result = await executeSelectedCheckIn({
      account: account(),
      globalAutomaticExecutionEnabled: true,
      context: {
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Background,
        protectionBypassExecution: userCommandExecution(
          PROTECTION_BYPASS_USER_COMMANDS.ManualCheckin,
        ),
      },
    })
    expect(result).toMatchObject({ kind: "blocked" })
    expect(release).toHaveBeenCalledOnce()
    expect(
      vi
        .mocked(sendTabMessageWithRetry)
        .mock.calls.every(
          ([, r]) =>
            (r as { action: string }).action ===
            RuntimeActionIds.ContentImageRewardReady,
        ),
    ).toBe(true)
  })
  it("rejects an account registered under another type", async () => {
    expect(
      createImageRewardProvider("songbey").getReadiness({
        ...account(),
        site_type: "lupi",
      }),
    ).toMatchObject({ ready: false })
  })
  it("reconciles a lost runtime acknowledgement as uncertain without retrying", async () => {
    vi.mocked(sendTabMessageWithRetry).mockRejectedValue(
      new Error("port disconnected"),
    )
    const lifecycle = createAutoCheckinMutationLifecycle()
    const result = await createImageRewardProvider("songbey").checkIn(
      account(),
      {
        tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Background,
        protectionBypassExecution: userCommandExecution(
          PROTECTION_BYPASS_USER_COMMANDS.ManualCheckin,
        ),
        mutationLifecycle: lifecycle,
      },
    )
    expect(result).toMatchObject({ status: "uncertain" })
    expect(lifecycle.dispatched).toBe(true)
    expect(sendTabMessageWithRetry).toHaveBeenCalledTimes(1)
    expect(sendTabMessageWithRetry).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        action: RuntimeActionIds.ContentClaimImageReward,
        expectedUserId: "user-1",
      }),
      { maxAttempts: 1 },
    )
  })
  it("refreshes a receiver that predates the image reward protocol", async () => {
    vi.mocked(sendTabMessageWithRetry)
      .mockResolvedValueOnce({ ready: true })
      .mockResolvedValue({ ready: true, protocolVersion: 1 })
    vi.mocked(getTab).mockResolvedValue({
      id: 1,
      status: "complete",
    } as browser.tabs.Tab)
    await ensureImageRewardReceiver(1)
    expect(reloadTab).toHaveBeenCalledOnce()
  })
  it("never persists a different FlowRealm user's page credential", async () => {
    const a = {
      ...account(),
      site_type: "flowrealm" as const,
      site_url: "https://images.aihappy.indevs.in",
      account_info: { ...account().account_info, access_token: "saved" },
    }
    vi.mocked(getAllTabs).mockResolvedValue([
      { id: 1, url: a.site_url },
    ] as browser.tabs.Tab[])
    vi.mocked(sendTabMessageWithRetry)
      .mockResolvedValueOnce({ ready: true, protocolVersion: 1 })
      .mockResolvedValue({
        success: true,
        observation: { userId: "other" },
        accessToken: "other-token",
      })
    await createImageRewardProvider("flowrealm").prepareExecution!(a)
    expect(accountConfigStore.mutate).not.toHaveBeenCalled()
    expect(a.account_info.access_token).toBe("saved")
  })
})
