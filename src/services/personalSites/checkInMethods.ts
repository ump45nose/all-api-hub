import { AUTO_CHECKIN_METHOD_IDS } from "~/constants/checkIn"
import { AGENT_ROUTER_ORIGINS } from "~/services/accountLogin/providers/agentrouter/config"
import { SITE_TYPES } from "~/services/accountSiteDefinitions/identifiers"
import type { AutoCheckinMethodDefinition } from "~/services/checkin/autoCheckin/providers/registry"
import { IMAGE_REWARD_SITES } from "~/services/checkin/imageRewards/protocol"
import type { CheckInMethodId } from "~/types/checkIn"

import type { PersonalCheckInMethodId } from "./identifiers"
import {
  PERSONAL_BROWSER_CHECKIN_SITES,
  PERSONAL_IMAGE_REWARD_SITES,
} from "./sites"

const OFFICIAL_CHECK_IN_METHOD_SOURCE = {
  kind: "official",
} as const satisfies AutoCheckinMethodDefinition["source"]

const { windhub, wisart, pipi, xiaobai, fengwind, luckyg, ddcat } =
  PERSONAL_BROWSER_CHECKIN_SITES
const { songbey, flowrealm, lupi } = PERSONAL_IMAGE_REWARD_SITES

export const PERSONAL_AUTO_CHECKIN_METHOD_DEFINITIONS = {
  [AUTO_CHECKIN_METHOD_IDS.WindhubBrowserCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.WindhubBrowserCheckIn,
    siteTypes: [SITE_TYPES.WINDHUB],
    origins: [windhub.origin],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: false,
    feedbackStatusRoutes: [],
    legacy: false,
    newAccountCompatibility: false,
  },
  [AUTO_CHECKIN_METHOD_IDS.WisArtBrowserCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.WisArtBrowserCheckIn,
    siteTypes: [SITE_TYPES.WISART],
    origins: [wisart.origin],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: false,
    feedbackStatusRoutes: [],
    legacy: false,
    newAccountCompatibility: false,
  },
  [AUTO_CHECKIN_METHOD_IDS.PipiBrowserCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.PipiBrowserCheckIn,
    siteTypes: [SITE_TYPES.PIPI],
    origins: [pipi.origin],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: false,
    feedbackStatusRoutes: [],
    legacy: false,
    newAccountCompatibility: false,
  },
  [AUTO_CHECKIN_METHOD_IDS.XiaobaiBrowserCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.XiaobaiBrowserCheckIn,
    siteTypes: [SITE_TYPES.XIAOBAI_BROWSER],
    origins: [xiaobai.origin],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: false,
    feedbackStatusRoutes: [],
    legacy: false,
    newAccountCompatibility: false,
  },
  [AUTO_CHECKIN_METHOD_IDS.FengwindBrowserCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.FengwindBrowserCheckIn,
    siteTypes: [SITE_TYPES.FENGWIND_WELFARE],
    origins: [fengwind.origin],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: false,
    feedbackStatusRoutes: [],
    legacy: false,
    newAccountCompatibility: false,
  },
  [AUTO_CHECKIN_METHOD_IDS.LuckyGFreeDraw]: {
    id: AUTO_CHECKIN_METHOD_IDS.LuckyGFreeDraw,
    siteTypes: [SITE_TYPES.LUCKYG],
    origins: [luckyg.origin],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: false,
    feedbackStatusRoutes: [],
    legacy: false,
    newAccountCompatibility: false,
  },
  [AUTO_CHECKIN_METHOD_IDS.DdcatBrowserCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.DdcatBrowserCheckIn,
    siteTypes: [SITE_TYPES.DDCAT],
    origins: [ddcat.origin],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: false,
    feedbackStatusRoutes: [],
    legacy: false,
    newAccountCompatibility: false,
  },
  [AUTO_CHECKIN_METHOD_IDS.SongbeyBrowserCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.SongbeyBrowserCheckIn,
    siteTypes: [SITE_TYPES.SONGBEY],
    origins: [songbey.origin],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: true,
    feedbackStatusRoutes: [{ path: IMAGE_REWARD_SITES.songbey.status }],
    legacy: false,
    newAccountCompatibility: false,
  },
  [AUTO_CHECKIN_METHOD_IDS.FlowRealmBrowserCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.FlowRealmBrowserCheckIn,
    siteTypes: [SITE_TYPES.FLOWREALM],
    origins: [flowrealm.origin],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: true,
    feedbackStatusRoutes: [{ path: IMAGE_REWARD_SITES.flowrealm.status }],
    legacy: false,
    newAccountCompatibility: false,
  },
  [AUTO_CHECKIN_METHOD_IDS.LupiBrowserCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.LupiBrowserCheckIn,
    siteTypes: [SITE_TYPES.LUPI],
    origins: [lupi.origin],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: true,
    feedbackStatusRoutes: [{ path: IMAGE_REWARD_SITES.lupi.status }],
    legacy: false,
    newAccountCompatibility: false,
  },
} as const satisfies Record<
  PersonalCheckInMethodId,
  AutoCheckinMethodDefinition
>

/**
 * Browser actions and free draws must not be replayed after an uncertain
 * POST. WONG is included because its personal path clicks the site's button.
 */
export const PERSONAL_NON_REPEAT_SAFE_CHECKIN_METHOD_IDS = [
  AUTO_CHECKIN_METHOD_IDS.WongGongyiDailyCheckIn,
  AUTO_CHECKIN_METHOD_IDS.WindhubBrowserCheckIn,
  AUTO_CHECKIN_METHOD_IDS.WisArtBrowserCheckIn,
  AUTO_CHECKIN_METHOD_IDS.PipiBrowserCheckIn,
  AUTO_CHECKIN_METHOD_IDS.XiaobaiBrowserCheckIn,
  AUTO_CHECKIN_METHOD_IDS.FengwindBrowserCheckIn,
  AUTO_CHECKIN_METHOD_IDS.LuckyGFreeDraw,
  AUTO_CHECKIN_METHOD_IDS.DdcatBrowserCheckIn,
  AUTO_CHECKIN_METHOD_IDS.SongbeyBrowserCheckIn,
  AUTO_CHECKIN_METHOD_IDS.FlowRealmBrowserCheckIn,
  AUTO_CHECKIN_METHOD_IDS.LupiBrowserCheckIn,
] as const satisfies readonly CheckInMethodId[]

/**
 * Agent Router's login reward is identified by its exact verified origin, even
 * when an older saved account has a different New API family site type.
 */
export function getPersonalCandidateMethodIds(
  siteUrl?: string,
): CheckInMethodId[] | undefined {
  if (!siteUrl) return undefined
  try {
    const origin = new URL(siteUrl).origin
    return AGENT_ROUTER_ORIGINS.some((candidate) => candidate === origin)
      ? [AUTO_CHECKIN_METHOD_IDS.AgentRouterLoginCheckIn]
      : undefined
  } catch {
    return undefined
  }
}

/** Applies {@link getPersonalCandidateMethodIds} to executable registrations. */
export function filterPersonalCandidates<T extends { id: CheckInMethodId }>(
  registrations: readonly T[],
  siteUrl?: string,
): T[] | undefined {
  const methodIds = getPersonalCandidateMethodIds(siteUrl)
  return methodIds
    ? registrations.filter((registration) =>
        methodIds.includes(registration.id),
      )
    : undefined
}
