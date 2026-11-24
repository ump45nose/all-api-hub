import { describe, expect, it, vi } from "vitest"

import {
  fetchXingchiStatus,
  parseXingchiAward,
  parseXingchiStatus,
  performXingchiCheckIn,
} from "~/services/apiService/sub2api/checkin/xingchiCheckIn"
import { fetchApiResponse } from "~/services/apiTransport/request"
import type { ApiServiceRequest } from "~/services/apiTransport/type"
import { AuthTypeEnum } from "~/types"

vi.mock("~/services/apiTransport/request", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/services/apiTransport/request")>()),
  fetchApiResponse: vi.fn(),
}))

const response = (data: unknown) => ({
  ok: true,
  status: 200,
  headers: {},
  body: { code: 0, message: "success", data },
})
const request: ApiServiceRequest = {
  baseUrl: "https://xingchiapi.com",
  auth: {
    authType: AuthTypeEnum.AccessToken,
    accessToken: "test-token",
    userId: "42",
  },
}

describe("星驰 check-in protocol", () => {
  it("uses claimed_today as proof and rejects another deployment's status", () => {
    expect(
      parseXingchiStatus(response({ enabled: true, claimed_today: true })),
    ).toEqual({
      enabled: true,
      checkedInToday: true,
    })
    expect(() =>
      parseXingchiStatus(response({ enabled: true, checked_in_today: true })),
    ).toThrow()
  })

  it("makes a read-only status request and keeps the native POST separate", async () => {
    const fetch = vi.mocked(fetchApiResponse)
    fetch.mockResolvedValueOnce(
      response({ enabled: true, claimed_today: false }),
    )
    await expect(fetchXingchiStatus(request)).resolves.toMatchObject({
      checkedInToday: false,
    })
    expect(fetch).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        endpoint: expect.stringMatching(/^\/api\/v1\/user\/checkin\?timezone=/),
        options: expect.objectContaining({ method: "GET" }),
      }),
    )
    fetch.mockResolvedValueOnce(
      response({ amount: 300, status: { claimed_today: true } }),
    )
    await expect(performXingchiCheckIn(request, {})).resolves.toBe(300)
    expect(fetch).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        endpoint: "/api/v1/user/checkin",
        options: expect.objectContaining({ method: "POST" }),
      }),
    )
    expect(() =>
      parseXingchiAward(
        response({ amount: 300, status: { claimed_today: false } }),
      ),
    ).toThrow()
  })
})
