import {
  CHECK_IN_METHOD_AVAILABILITIES,
  CHECK_IN_METHOD_STATUS_OUTCOMES,
  CHECK_IN_METHOD_TODAY_STATUSES,
} from "~/constants/checkIn"
import { fetchSub2ApiData } from "~/services/apiService/sub2api/account/dashboardRequest"
import { parseSub2ApiEnvelope } from "~/services/apiService/sub2api/parsing"
import { fetchApi } from "~/services/apiTransport/request"
import {
  LOXO_CHECKIN_ENDPOINT,
  LOXO_CHECKIN_URL,
} from "~/services/personalSites/sites"
import type { SiteAccount } from "~/types"
import {
  AUTO_CHECKIN_SKIP_REASON,
  CHECKIN_RESULT_STATUS,
} from "~/types/autoCheckin"

import { getCheckInMethodUnknownReason } from "../errors"
import type { AutoCheckinProvider } from "./contracts"
import { detectWithStatusReadback } from "./detection"
import { AUTO_CHECKIN_PROVIDER_FALLBACK_MESSAGE_KEYS as messages } from "./shared"
import {
  createSub2ApiCheckInMutationRequest,
  createSub2ApiCheckInReadRequest,
  failedSub2ApiCheckIn,
  getSub2ApiCheckInReadiness,
  mapSub2ApiCheckInMutationError,
  readUsdReward,
  toSub2ApiCheckInStatus,
} from "./sub2apiShared"

interface LoxoCheckInStatus {
  enabled: boolean
  checked_in_today: boolean
  captcha_required: boolean
  today_reward?: number
}

const getStatus: NonNullable<AutoCheckinProvider["getStatus"]> = async (
  context,
) => {
  try {
    const status = await fetchSub2ApiData<LoxoCheckInStatus>(
      createSub2ApiCheckInReadRequest(context),
      LOXO_CHECKIN_ENDPOINT,
      { method: "GET", cache: "no-store" },
    )
    if (
      typeof status?.enabled !== "boolean" ||
      typeof status.checked_in_today !== "boolean" ||
      typeof status.captcha_required !== "boolean"
    ) {
      return {
        outcome: CHECK_IN_METHOD_STATUS_OUTCOMES.Unknown,
        reason: "invalid_response",
        attemptedAt: context.observedAt,
      }
    }
    return {
      ...toSub2ApiCheckInStatus(
        {
          enabled: status.enabled,
          checkedInToday: status.checked_in_today,
        },
        context.observedAt,
      ),
      requiresManualVerification: status.captcha_required,
    }
  } catch (error) {
    return {
      outcome: CHECK_IN_METHOD_STATUS_OUTCOMES.Unknown,
      reason: getCheckInMethodUnknownReason(error),
      attemptedAt: context.observedAt,
    }
  }
}

export const loxoProvider: AutoCheckinProvider = {
  requiresAuthoritativeStatusBeforeMutation: true,
  getReadiness: getSub2ApiCheckInReadiness,
  getStatus,
  detect: (context) => detectWithStatusReadback(context, getStatus),

  async checkIn(account, context) {
    const status = context.statusProof
    if (
      status?.availability !== CHECK_IN_METHOD_AVAILABILITIES.Enabled ||
      status.today !== CHECK_IN_METHOD_TODAY_STATUSES.NotChecked
    )
      return failedSub2ApiCheckIn(AUTO_CHECKIN_SKIP_REASON.STATUS_UNAVAILABLE)
    if (status.requiresManualVerification !== false) {
      return {
        status: CHECKIN_RESULT_STATUS.FAILED,
        reasonCode: AUTO_CHECKIN_SKIP_REASON.MANUAL_VERIFICATION_REQUIRED,
        messageKey: messages.nativePageVerificationRequired,
        messageParams: { checkInUrl: LOXO_CHECKIN_URL },
      }
    }

    try {
      const request = createSub2ApiCheckInMutationRequest(
        account as SiteAccount,
        context,
      )
      const response = await fetchApi<unknown>(request, {
        endpoint: LOXO_CHECKIN_ENDPOINT,
        options: { method: "POST", body: "{}" },
      })
      const result = parseSub2ApiEnvelope<Partial<LoxoCheckInStatus>>(
        response,
        LOXO_CHECKIN_ENDPOINT,
      )
      const confirmed = await getStatus({ request, observedAt: Date.now() })
      if (
        confirmed?.outcome !== CHECK_IN_METHOD_STATUS_OUTCOMES.Known ||
        confirmed.today !== CHECK_IN_METHOD_TODAY_STATUSES.Checked
      ) {
        return {
          status: CHECKIN_RESULT_STATUS.UNCERTAIN,
          reasonCode: AUTO_CHECKIN_SKIP_REASON.CHECKIN_UNCONFIRMED,
        }
      }
      return {
        status: CHECKIN_RESULT_STATUS.SUCCESS,
        reward: readUsdReward(result?.today_reward),
      }
    } catch (error) {
      return mapSub2ApiCheckInMutationError(error, context)
    }
  },
}
