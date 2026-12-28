import { ACCOUNT_LOGIN_PROVIDERS } from "~/constants/accountLogin"
import { BROWSER_LOGIN_STATUS } from "~/constants/browserLogin"
import { SITE_TYPES, type AccountSiteType } from "~/constants/siteType"
import { loginAccount } from "~/services/accountLogin"
import { normalizeAccountIdentity } from "~/services/accounts/identity/accountIdentity"
import {
  LOXO_CHECKIN_ORIGIN,
  PERSONAL_BROWSER_CHECKIN_SITES,
} from "~/services/personalSites/sites"
import { getErrorMessage } from "~/utils/core/error"
import { safeRandomUUID } from "~/utils/core/identifier"
import { createLogger } from "~/utils/core/logger"

const logger = createLogger("CheckinBrowserLoginRecovery")

const HUAN_ORIGIN = PERSONAL_BROWSER_CHECKIN_SITES.huan.origin

/**
 * The two online check-in pages that may restore their browser login through
 * the deployment's own LinuxDO OAuth when the ordinary check-in page is signed
 * out. Both origins are exact and both consume the same LinuxDO identity
 * session already held by the regular Chrome profile.
 */
const RECOVERABLE_SITES: Readonly<
  Record<"huan" | "loxo", { origin: string; siteType: AccountSiteType }>
> = {
  huan: { origin: HUAN_ORIGIN, siteType: SITE_TYPES.NEW_API },
  loxo: { origin: LOXO_CHECKIN_ORIGIN, siteType: SITE_TYPES.SUB2API },
}

/**
 * Re-authenticate a signed-out check-in page through the site's native OAuth protocol,
 * using the persisted browser identity. Never creates accounts, never performs a
 * claim, and requires the server-verified identity to equal the saved account.
 * Callers must only invoke this after confirming the site page is anonymous;
 * healthy signed-in sessions must not be logged out just to start a check-in.
 */
export async function recoverCheckinBrowserLogin(params: {
  purpose: keyof typeof RECOVERABLE_SITES
  expectedUserId: unknown
}): Promise<boolean> {
  const expectedUserId = normalizeAccountIdentity(params.expectedUserId)
  const site = RECOVERABLE_SITES[params.purpose]
  if (!expectedUserId || !site) return false

  try {
    const result = await loginAccount({
      account: {
        site_url: site.origin,
        site_type: site.siteType,
        account_info: { id: expectedUserId },
      },
      methodId: ACCOUNT_LOGIN_PROVIDERS.LinuxDo,
      requestId: safeRandomUUID(`${params.purpose}-checkin-browser-login`),
      attended: true,
      useTrustedBrowserSupport: true,
    })
    logger.info("Native check-in browser OAuth completed", {
      purpose: params.purpose,
      status: result.status,
      identityMatched:
        "identity" in result ? result.identity === expectedUserId : false,
      message: "message" in result ? result.message : undefined,
    })
    return (
      result.status === BROWSER_LOGIN_STATUS.Authenticated &&
      normalizeAccountIdentity(result.identity) === expectedUserId
    )
  } catch (error) {
    logger.info("Native check-in browser OAuth failed", {
      purpose: params.purpose,
      error: getErrorMessage(error),
    })
    return false
  }
}
