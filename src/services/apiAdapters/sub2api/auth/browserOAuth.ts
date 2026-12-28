import { BROWSER_LOGIN_SESSION_KEYS } from "~/constants/browserLogin"
import { BROWSER_OAUTH_COMPLETION_STATUS } from "~/constants/browserOAuth"
import { RuntimeActionIds } from "~/constants/runtimeActions"
import {
  buildSub2ApiOAuthStartUrl,
  isSub2ApiOAuthCompletionUrl,
  normalizeSub2ApiLoginIdentity,
  type Sub2ApiOAuthProvider,
} from "~/services/apiService/sub2api/oauth/protocol"
import type { BrowserOAuthFlow } from "~/services/browserOAuth/browserOAuth"
import { isRecord } from "~/utils/core/object"

/** Sub2API owns its routes, response envelope and website Bearer session. */
export function createSub2ApiOAuthFlow(input: {
  provider: Sub2ApiOAuthProvider
  origin: string
  requestId: string
  loginPath: string
}): BrowserOAuthFlow<undefined> {
  return {
    id: "sub2api-" + input.provider,
    concurrencyKey: BROWSER_LOGIN_SESSION_KEYS.Sub2Api,
    displayName: "Sub2API",
    loginPath: input.loginPath,
    prepareAction: RuntimeActionIds.ContentPrepareSub2ApiOAuth,
    prepareDetails: { loginProvider: input.provider },
    completeAction: RuntimeActionIds.ContentCompleteSub2ApiOAuth,
    clearEvidenceAction: RuntimeActionIds.ContentClearSub2ApiOAuthEvidence,
    parsePreparation(response) {
      if (!isRecord(response)) return null
      if (response.success === true) {
        return typeof response.authorizationUrl === "string"
          ? { authorizationUrl: response.authorizationUrl }
          : null
      }
      if (response.reason === "interaction_required") {
        return {
          status: "interaction_required",
          message: "Sub2API requires interactive verification before OAuth.",
        }
      }
      if (response.reason === "unsupported") return { status: "unsupported" }
      if (response.reason === "uncertain") {
        return {
          status: "uncertain",
          message: "The Sub2API logout response could not be confirmed.",
        }
      }
      return null
    },
    parseCompletion(response) {
      if (!isRecord(response))
        return { status: BROWSER_OAUTH_COMPLETION_STATUS.Invalid }
      if (response.reason === "identity_mismatch") {
        return { status: "identity_mismatch" }
      }
      if (response.reason === "interaction_required") {
        return { status: "interaction_required" }
      }
      const identity = normalizeSub2ApiLoginIdentity(response.identity)
      return response.success === true && identity
        ? {
            status: BROWSER_OAUTH_COMPLETION_STATUS.Verified,
            identity,
            evidence: undefined,
          }
        : { status: BROWSER_OAUTH_COMPLETION_STATUS.Invalid }
    },
    ...(input.provider === "linuxdo"
      ? {
          authorizationInteraction: {
            action: RuntimeActionIds.ContentApproveLinuxDoOAuth,
            isInteractionUrl(current: URL, requested: URL) {
              // The prepare response is the deployment's own exact start
              // route. The browser then follows the server's redirect to
              // LinuxDO. Bind that final page to the verified callback and
              // required OAuth parameters; the backend owns client_id/state.
              return (
                requested.href ===
                  buildSub2ApiOAuthStartUrl(
                    input.origin,
                    input.provider,
                    input.requestId,
                  ) &&
                current.protocol === "https:" &&
                current.origin === "https://connect.linux.do" &&
                current.pathname === "/oauth2/authorize" &&
                current.searchParams.get("response_type") === "code" &&
                current.searchParams.get("redirect_uri") ===
                  `${input.origin}/api/v1/auth/oauth/${input.provider}/callback` &&
                Boolean(current.searchParams.get("client_id")) &&
                Boolean(current.searchParams.get("state"))
              )
            },
          },
        }
      : {}),
    isAuthorizationUrl(url) {
      // Only navigate to the site's selected backend start route. The backend
      // owns the subsequent IdP redirect, so no client ID/state is fabricated here.
      return (
        url.href ===
        buildSub2ApiOAuthStartUrl(input.origin, input.provider, input.requestId)
      )
    },
    isCompletionUrl(url, origin) {
      return (
        origin === input.origin &&
        isSub2ApiOAuthCompletionUrl(url, origin, input.requestId)
      )
    },
  }
}
