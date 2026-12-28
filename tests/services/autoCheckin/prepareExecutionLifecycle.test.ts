import { afterEach, describe, expect, it, vi } from "vitest"

import {
  CHECK_IN_METHOD_AVAILABILITIES,
  CHECK_IN_METHOD_STATUS_OUTCOMES,
} from "~/constants/checkIn"
import { SITE_TYPES } from "~/constants/siteType"
import { ApiError } from "~/services/apiTransport/errors"
import { createCompatibilityCheckInConfig } from "~/services/checkin/autoCheckin/configuration/compatibilityConfig"
import { executeSelectedCheckIn } from "~/services/checkin/autoCheckin/methods"
import { autoCheckinMethodRegistry } from "~/services/checkin/autoCheckin/providers"
import { PROTECTION_BYPASS_USER_COMMANDS } from "~/services/protectionBypass/contracts"
import { TEMP_WINDOW_REQUEST_SOURCES } from "~/types/tempWindowFetch"
import { userCommandExecution } from "~~/tests/services/protectionBypass/fixtures"
import { buildSiteAccount } from "~~/tests/test-utils/factories"

describe("prepared check-in execution resources", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const getNewApiExecutionRegistration = () => {
    const registration = autoCheckinMethodRegistry.resolveById(
      "new-api:daily-checkin",
    )
    if (!registration?.provider.getStatus) {
      throw new Error("New API check-in status reader is not registered")
    }
    return registration
  }

  const createNewApiExecutionAccount = () =>
    buildSiteAccount({
      site_type: SITE_TYPES.NEW_API,
      checkIn: createCompatibilityCheckInConfig({
        siteType: SITE_TYPES.NEW_API,
        supported: true,
        automaticExecutionEnabled: true,
      }),
    })

  const createUnrecordedMethodAccount = () =>
    buildSiteAccount({
      site_type: SITE_TYPES.NEW_API,
      checkIn: {
        automaticExecutionEnabled: true,
        methodKnowledge: { methods: {} },
        selection: { mode: "manual", methodId: "new-api:daily-checkin" },
      },
    })

  const createExecutionContext = () => ({
    tempWindowRequestSource: TEMP_WINDOW_REQUEST_SOURCES.Background,
    protectionBypassExecution: userCommandExecution(
      PROTECTION_BYPASS_USER_COMMANDS.ManualCheckin,
    ),
  })

  const notCheckedStatus = () => ({
    outcome: CHECK_IN_METHOD_STATUS_OUTCOMES.Known,
    availability: CHECK_IN_METHOD_AVAILABILITIES.Enabled,
    today: "not_checked" as const,
    evidence: { source: "probe" as const, observedAt: Date.now() },
  })

  const unsupportedDetection = {
    outcome: "unsupported" as const,
    evidence: { source: "probe" as const, observedAt: 400 },
  }

  it.each([false, true])(
    "releases prepared execution resources after the status gate (checked=%s)",
    async (checked) => {
      const registration = getNewApiExecutionRegistration()
      const release = vi.fn().mockResolvedValue(undefined)
      const prepare = vi
        .spyOn(registration.provider, "prepareExecution")
        .mockResolvedValue({ release })
      const status = vi
        .spyOn(registration.provider, "getStatus")
        .mockResolvedValue({
          outcome: CHECK_IN_METHOD_STATUS_OUTCOMES.Known,
          availability: CHECK_IN_METHOD_AVAILABILITIES.Enabled,
          today: checked ? "checked" : "not_checked",
          evidence: { source: "probe", observedAt: Date.now() },
        })
      const checkIn = vi
        .spyOn(registration.provider, "checkIn")
        .mockResolvedValue({ status: "success" })
      await executeSelectedCheckIn({
        account: createNewApiExecutionAccount(),
        globalAutomaticExecutionEnabled: true,
        context: createExecutionContext(),
      })
      expect(prepare).toHaveBeenCalledTimes(1)
      expect(release).toHaveBeenCalledTimes(1)
      expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(
        status.mock.invocationCallOrder[0]!,
      )
      expect(status.mock.invocationCallOrder[0]).toBeLessThan(
        release.mock.invocationCallOrder[0]!,
      )
      expect(checkIn).toHaveBeenCalledTimes(checked ? 0 : 1)
    },
  )

  it("releases prepared execution resources after a provider exception", async () => {
    const registration = getNewApiExecutionRegistration()
    const release = vi.fn().mockResolvedValue(undefined)
    vi.spyOn(registration.provider, "prepareExecution").mockResolvedValue({
      release,
    })
    vi.spyOn(registration.provider, "getStatus").mockResolvedValue({
      outcome: "known",
      availability: "enabled",
      today: "not_checked",
      evidence: { source: "probe", observedAt: Date.now() },
    })
    vi.spyOn(registration.provider, "checkIn").mockRejectedValue(
      new Error("provider_failed"),
    )
    await expect(
      executeSelectedCheckIn({
        account: createNewApiExecutionAccount(),
        globalAutomaticExecutionEnabled: true,
        context: createExecutionContext(),
      }),
    ).rejects.toThrow("provider_failed")
    expect(release).toHaveBeenCalledTimes(1)
  })

  it("prepares nothing when the provider is not ready", async () => {
    const registration = getNewApiExecutionRegistration()
    vi.spyOn(registration.provider, "getReadiness").mockReturnValue({
      ready: false,
      reason: "credentials_missing",
    })
    const prepare = vi
      .spyOn(registration.provider, "prepareExecution")
      .mockResolvedValue(undefined)

    await expect(
      executeSelectedCheckIn({
        account: createNewApiExecutionAccount(),
        globalAutomaticExecutionEnabled: true,
        context: createExecutionContext(),
      }),
    ).resolves.toEqual({ kind: "skipped", reason: "credentials_missing" })
    expect(prepare).not.toHaveBeenCalled()
  })

  it("reports a failed preparation as a status read failure without reading status", async () => {
    const registration = getNewApiExecutionRegistration()
    vi.spyOn(registration.provider, "prepareExecution").mockRejectedValue(
      new ApiError("Not Found", 404),
    )
    const status = vi
      .spyOn(registration.provider, "getStatus")
      .mockResolvedValue(notCheckedStatus())
    const checkIn = vi
      .spyOn(registration.provider, "checkIn")
      .mockResolvedValue({ status: "success" })

    await expect(
      executeSelectedCheckIn({
        account: createNewApiExecutionAccount(),
        globalAutomaticExecutionEnabled: true,
        context: createExecutionContext(),
      }),
    ).resolves.toEqual({
      kind: "blocked",
      completedAt: expect.any(Number),
      reason: "method_unsupported",
      retryable: false,
    })
    expect(status).not.toHaveBeenCalled()
    expect(checkIn).not.toHaveBeenCalled()
  })

  it("keeps the execution result when releasing resources fails", async () => {
    const registration = getNewApiExecutionRegistration()
    const release = vi.fn().mockRejectedValue(new Error("release failed"))
    vi.spyOn(registration.provider, "prepareExecution").mockResolvedValue({
      release,
    })
    vi.spyOn(registration.provider, "getStatus").mockResolvedValue(
      notCheckedStatus(),
    )
    vi.spyOn(registration.provider, "checkIn").mockResolvedValue({
      status: "success",
    })

    await expect(
      executeSelectedCheckIn({
        account: createNewApiExecutionAccount(),
        globalAutomaticExecutionEnabled: true,
        context: createExecutionContext(),
      }),
    ).resolves.toMatchObject({
      kind: "executed",
      methodId: "new-api:daily-checkin",
      result: { status: "success" },
    })
    expect(release).toHaveBeenCalledTimes(1)
  })

  it("marks the status gate and readback as check-in execution reads", async () => {
    const registration = getNewApiExecutionRegistration()
    vi.spyOn(registration.provider, "prepareExecution").mockResolvedValue(
      undefined,
    )
    const status = vi
      .spyOn(registration.provider, "getStatus")
      .mockResolvedValue(notCheckedStatus())
    vi.spyOn(registration.provider, "checkIn").mockResolvedValue({
      status: "uncertain",
      reasonCode: "checkin_unconfirmed",
    })

    await executeSelectedCheckIn({
      account: createNewApiExecutionAccount(),
      globalAutomaticExecutionEnabled: true,
      context: createExecutionContext(),
    })

    expect(status).toHaveBeenCalledTimes(2)
    for (const [context] of status.mock.calls) {
      expect(context).toMatchObject({ forCheckInExecution: true })
    }
  })

  it("holds prepared resources around the selected-method probe", async () => {
    const registration = getNewApiExecutionRegistration()
    const release = vi.fn().mockResolvedValue(undefined)
    const readiness = vi.spyOn(registration.provider, "getReadiness")
    const prepare = vi
      .spyOn(registration.provider, "prepareExecution")
      .mockResolvedValue({ release })
    const detect = vi.fn().mockResolvedValue(unsupportedDetection)
    const attempt = registration.provider.forExecution!(
      createExecutionContext(),
    )
    vi.spyOn(registration.provider, "forExecution").mockReturnValue({
      ...attempt,
      detect,
    })

    await expect(
      executeSelectedCheckIn({
        account: createUnrecordedMethodAccount(),
        globalAutomaticExecutionEnabled: true,
        context: createExecutionContext(),
      }),
    ).resolves.toEqual({ kind: "skipped", reason: "method_unsupported" })

    expect(prepare).toHaveBeenCalledTimes(1)
    expect(detect).toHaveBeenCalledWith(
      expect.objectContaining({ forCheckInExecution: true }),
    )
    expect(readiness.mock.invocationCallOrder[0]).toBeLessThan(
      prepare.mock.invocationCallOrder[0]!,
    )
    expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(
      detect.mock.invocationCallOrder[0]!,
    )
    expect(detect.mock.invocationCallOrder[0]).toBeLessThan(
      release.mock.invocationCallOrder[0]!,
    )
  })

  it("skips the selected-method probe when the provider is not ready", async () => {
    const registration = getNewApiExecutionRegistration()
    vi.spyOn(registration.provider, "getReadiness").mockReturnValue({
      ready: false,
      reason: "credentials_missing",
    })
    const prepare = vi
      .spyOn(registration.provider, "prepareExecution")
      .mockResolvedValue(undefined)
    const detect = vi
      .spyOn(registration.provider, "detect")
      .mockResolvedValue(unsupportedDetection)

    await expect(
      executeSelectedCheckIn({
        account: createUnrecordedMethodAccount(),
        globalAutomaticExecutionEnabled: true,
        context: createExecutionContext(),
      }),
    ).resolves.toEqual({ kind: "skipped", reason: "method_not_matched" })
    expect(prepare).not.toHaveBeenCalled()
    expect(detect).not.toHaveBeenCalled()
  })

  it("keeps the probe result when releasing its resources fails", async () => {
    const registration = getNewApiExecutionRegistration()
    const release = vi.fn().mockRejectedValue(new Error("release failed"))
    vi.spyOn(registration.provider, "prepareExecution").mockResolvedValue({
      release,
    })
    vi.spyOn(registration.provider, "detect").mockResolvedValue(
      unsupportedDetection,
    )

    await expect(
      executeSelectedCheckIn({
        account: createUnrecordedMethodAccount(),
        globalAutomaticExecutionEnabled: true,
        context: createExecutionContext(),
      }),
    ).resolves.toEqual({ kind: "skipped", reason: "method_unsupported" })
    expect(release).toHaveBeenCalledTimes(1)
  })
})
