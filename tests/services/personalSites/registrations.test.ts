import { describe, expect, it } from "vitest"

import { AUTO_CHECKIN_METHOD_IDS } from "~/constants/checkIn"
import {
  ACCOUNT_SITE_ADAPTER_FAMILIES,
  ACCOUNT_SITE_TYPES,
  SITE_TYPES,
} from "~/constants/siteType"
import { getSiteRequestBudget } from "~/services/accountSiteDefinitions/requestLimits"
import { getSiteTypeCapabilities } from "~/services/apiAdapters/registry"
import { autoCheckinMethodRegistry } from "~/services/checkin/autoCheckin/providers"
import {
  getAutoCheckinCandidateMethodIds,
  NON_REPEAT_SAFE_CHECKIN_METHOD_IDS,
} from "~/services/checkin/autoCheckin/providers/registry"
import {
  PERSONAL_AUTO_CHECKIN_METHOD_DEFINITIONS,
  PERSONAL_NON_REPEAT_SAFE_CHECKIN_METHOD_IDS,
} from "~/services/personalSites/checkInMethods"
import { PERSONAL_AUTO_CHECKIN_PROVIDERS } from "~/services/personalSites/checkInProviders"
import {
  isBrowserCheckinSiteType,
  PERSONAL_ACCOUNT_SITE_DEFINITIONS,
  PERSONAL_ACCOUNT_SITE_TYPE_ORDER,
} from "~/services/personalSites/definitions"

describe("personal site registrations", () => {
  it("splices the personal account types after WONG in a fixed order", () => {
    expect(PERSONAL_ACCOUNT_SITE_TYPE_ORDER).toEqual([
      SITE_TYPES.WINDHUB,
      SITE_TYPES.WISART,
      SITE_TYPES.PIPI,
      SITE_TYPES.XIAOBAI_BROWSER,
      SITE_TYPES.FENGWIND_WELFARE,
      SITE_TYPES.LUCKYG,
      SITE_TYPES.DDCAT,
      SITE_TYPES.SONGBEY,
      SITE_TYPES.FLOWREALM,
      SITE_TYPES.LUPI,
    ])
    const wongIndex = ACCOUNT_SITE_TYPES.indexOf(SITE_TYPES.WONG_GONGYI)
    expect(
      ACCOUNT_SITE_TYPES.slice(
        wongIndex + 1,
        wongIndex + 1 + PERSONAL_ACCOUNT_SITE_TYPE_ORDER.length,
      ),
    ).toEqual(PERSONAL_ACCOUNT_SITE_TYPE_ORDER)
    expect(
      PERSONAL_ACCOUNT_SITE_TYPE_ORDER.every(isBrowserCheckinSiteType),
    ).toBe(true)
    expect(isBrowserCheckinSiteType(SITE_TYPES.WONG_GONGYI)).toBe(false)
  })

  it("registers each personal method with its own site type and provider", () => {
    for (const definition of Object.values(
      PERSONAL_AUTO_CHECKIN_METHOD_DEFINITIONS,
    )) {
      expect(autoCheckinMethodRegistry.resolveById(definition.id)).toEqual({
        id: definition.id,
        siteTypes: definition.siteTypes,
        origins: definition.origins,
        provider: PERSONAL_AUTO_CHECKIN_PROVIDERS[definition.id],
        compatibilityRegistration: false,
      })
      expect(
        getAutoCheckinCandidateMethodIds(
          definition.siteTypes[0],
          definition.origins[0],
        ),
      ).toEqual([definition.id])
    }
  })

  it("never queues replays for browser actions, free draws or WONG", () => {
    for (const id of PERSONAL_NON_REPEAT_SAFE_CHECKIN_METHOD_IDS) {
      expect(NON_REPEAT_SAFE_CHECKIN_METHOD_IDS.has(id)).toBe(true)
    }
    expect(PERSONAL_NON_REPEAT_SAFE_CHECKIN_METHOD_IDS).toEqual(
      expect.arrayContaining([
        AUTO_CHECKIN_METHOD_IDS.WongGongyiDailyCheckIn,
        ...Object.keys(PERSONAL_AUTO_CHECKIN_METHOD_DEFINITIONS),
      ]),
    )
  })

  it("offers only Agent Router login check-in on its origin for any saved type", () => {
    expect(
      autoCheckinMethodRegistry
        .getCandidates(SITE_TYPES.VELOERA, "https://agentrouter.org")
        .map(({ id }) => id),
    ).toEqual([AUTO_CHECKIN_METHOD_IDS.AgentRouterLoginCheckIn])
    expect(
      getAutoCheckinCandidateMethodIds(
        SITE_TYPES.VELOERA,
        "https://agentrouter.org",
      ),
    ).toEqual([AUTO_CHECKIN_METHOD_IDS.AgentRouterLoginCheckIn])
  })

  it("keeps browser-only sites free of balance APIs and on the fallback budget", () => {
    for (const {
      siteType,
      adapterFamily,
    } of PERSONAL_ACCOUNT_SITE_DEFINITIONS) {
      if (adapterFamily === ACCOUNT_SITE_ADAPTER_FAMILIES.Unsupported) {
        expect(getSiteTypeCapabilities(siteType).account).toBeUndefined()
      }
      expect(getSiteRequestBudget(siteType)).toBe(getSiteRequestBudget())
    }
  })
})
