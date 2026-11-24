import { executeAuthenticatedSub2ApiRequest } from "~/services/apiService/sub2api/auth/authLifecycle"
import { createCheckInCodeEnvelopeParser } from "~/services/apiService/sub2api/checkin/codeEnvelope"
import {
  createFreeApiDailyCheckInStatusEndpoint,
  FREE_API_CHECK_IN_ENDPOINT,
  resolveFreeApiCheckInTimezone,
} from "~/services/apiService/sub2api/checkin/freeApiCheckInProtocol"
import {
  executeSub2ApiCheckInWithRecovery,
  type Sub2ApiCheckInRecoveryOptions,
} from "~/services/apiService/sub2api/checkin/unauthorizedRecovery"
import { fetchApiResponse } from "~/services/apiTransport/request"
import type {
  ApiServiceRequest,
  ApiTransportResponse,
} from "~/services/apiTransport/type"

const { parseEnvelopeData, invalidResponse } =
  createCheckInCodeEnvelopeParser("星驰 API")

/** Shares the FreeAPI HTTP route. The two consoles use different status fields. */
export function parseXingchiStatus(response: ApiTransportResponse<unknown>) {
  const data = parseEnvelopeData(response, FREE_API_CHECK_IN_ENDPOINT)
  if (
    typeof data.enabled !== "boolean" ||
    typeof data.claimed_today !== "boolean"
  )
    throw invalidResponse(FREE_API_CHECK_IN_ENDPOINT)
  return { enabled: data.enabled, checkedInToday: data.claimed_today }
}

/** The dashboard receives the award and the resulting status from one POST. */
export function parseXingchiAward(response: ApiTransportResponse<unknown>) {
  const data = parseEnvelopeData(response, FREE_API_CHECK_IN_ENDPOINT)
  if (
    !data.status ||
    typeof data.status !== "object" ||
    !("claimed_today" in data.status) ||
    data.status.claimed_today !== true ||
    typeof data.amount !== "number" ||
    !Number.isFinite(data.amount) ||
    data.amount < 0
  )
    throw invalidResponse(FREE_API_CHECK_IN_ENDPOINT)
  return data.amount
}

/** Reads today's check-in state and only recovers authentication when requested. */
export function fetchXingchiStatus(
  request: ApiServiceRequest,
  recoverAuthentication = false,
) {
  return executeAuthenticatedSub2ApiRequest(
    request,
    FREE_API_CHECK_IN_ENDPOINT,
    async (authenticated) =>
      parseXingchiStatus(
        await fetchApiResponse(authenticated, {
          endpoint: createFreeApiDailyCheckInStatusEndpoint(
            resolveFreeApiCheckInTimezone(),
          ),
          options: { method: "GET", cache: "no-store" },
        }),
      ),
    recoverAuthentication
      ? {}
      : {
          proactiveRefresh: false,
          recoverMissingAccessToken: false,
          recoverUnauthorized: false,
        },
  )
}

/** Claims the daily award and rechecks eligibility before an auth recovery retry. */
export function performXingchiCheckIn(
  request: ApiServiceRequest,
  options: Sub2ApiCheckInRecoveryOptions,
) {
  return executeSub2ApiCheckInWithRecovery(
    request,
    FREE_API_CHECK_IN_ENDPOINT,
    async (authenticated) =>
      parseXingchiAward(
        await fetchApiResponse(authenticated, {
          endpoint: FREE_API_CHECK_IN_ENDPOINT,
          options: { method: "POST", cache: "no-store" },
        }),
      ),
    fetchXingchiStatus,
    options,
  )
}
