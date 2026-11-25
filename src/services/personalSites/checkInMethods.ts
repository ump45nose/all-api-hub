import { AUTO_CHECKIN_METHOD_IDS } from "~/constants/checkIn"
import { AGENT_ROUTER_ORIGINS } from "~/services/accountLogin/providers/agentrouter/config"
import { SITE_TYPES } from "~/services/accountSiteDefinitions/identifiers"
import type { AutoCheckinMethodDefinition } from "~/services/checkin/autoCheckin/providers/registry"
import { IMAGE_REWARD_SITES } from "~/services/checkin/imageRewards/protocol"
import type { CheckInMethodId } from "~/types/checkIn"

import type { PersonalCheckInMethodId } from "./identifiers"
import {
  IMAGE_PLAYGROUND_REWARD_SITE,
  LOXO_CHECKIN_ENDPOINT,
  LOXO_CHECKIN_ORIGIN,
  PERSONAL_BROWSER_CHECKIN_SITES,
  PERSONAL_IMAGE_REWARD_SITES,
  XINGCHI_CHECKIN_ORIGIN,
} from "./sites"

const OFFICIAL_CHECK_IN_METHOD_SOURCE = {
  kind: "official",
} as const satisfies AutoCheckinMethodDefinition["source"]

const { windhub, wisart, pipi, xiaobai, fengwind, luckyg, ddcat } =
  PERSONAL_BROWSER_CHECKIN_SITES
const { fortyTwo, ccwu, sudoBug, keungliang, huan } =
  PERSONAL_BROWSER_CHECKIN_SITES

const newApiBrowserMethod = (
  site: typeof ccwu | typeof sudoBug | typeof keungliang | typeof huan,
) =>
  ({
    id: site.methodId,
    siteTypes: [site.siteType],
    origins: [
      site.origin,
      ...("checkInOrigin" in site ? [site.checkInOrigin] : []),
    ],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: false,
    feedbackStatusRoutes: [],
    legacy: false,
    newAccountCompatibility: false,
  }) as const
const { songbey, flowrealm, lupi } = PERSONAL_IMAGE_REWARD_SITES

export const PERSONAL_AUTO_CHECKIN_METHOD_DEFINITIONS = {
  [AUTO_CHECKIN_METHOD_IDS.HuanBrowserCheckIn]: newApiBrowserMethod(huan),
  [AUTO_CHECKIN_METHOD_IDS.LoxoDailyCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.LoxoDailyCheckIn,
    siteTypes: [SITE_TYPES.SUB2API],
    origins: [LOXO_CHECKIN_ORIGIN],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: true,
    feedbackStatusRoutes: [{ path: LOXO_CHECKIN_ENDPOINT }],
    legacy: false,
    newAccountCompatibility: false,
  },
  [AUTO_CHECKIN_METHOD_IDS.CcwuBrowserCheckIn]: newApiBrowserMethod(ccwu),
  [AUTO_CHECKIN_METHOD_IDS.SudoBugBrowserCheckIn]: newApiBrowserMethod(sudoBug),
  [AUTO_CHECKIN_METHOD_IDS.KeungliangBrowserCheckIn]:
    newApiBrowserMethod(keungliang),
  [AUTO_CHECKIN_METHOD_IDS.FortyTwoBrowserCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.FortyTwoBrowserCheckIn,
    siteTypes: [fortyTwo.siteType],
    origins: [fortyTwo.origin],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: false,
    feedbackStatusRoutes: [],
    legacy: false,
    newAccountCompatibility: false,
  },
  [AUTO_CHECKIN_METHOD_IDS.WindhubBrowserCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.WindhubBrowserCheckIn,
    siteTypes: [SITE_TYPES.WINDHUB, SITE_TYPES.NEW_API],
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
  [AUTO_CHECKIN_METHOD_IDS.ImagePlaygroundBrowserCheckIn]: {
    id: AUTO_CHECKIN_METHOD_IDS.ImagePlaygroundBrowserCheckIn,
    siteTypes: [IMAGE_PLAYGROUND_REWARD_SITE.siteType],
    origins: [IMAGE_PLAYGROUND_REWARD_SITE.origin],
    source: OFFICIAL_CHECK_IN_METHOD_SOURCE,
    supportsStatusReadback: true,
    feedbackStatusRoutes: [{ path: IMAGE_REWARD_SITES.imagePlayground.status }],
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
  AUTO_CHECKIN_METHOD_IDS.CcwuBrowserCheckIn,
  AUTO_CHECKIN_METHOD_IDS.SudoBugBrowserCheckIn,
  AUTO_CHECKIN_METHOD_IDS.KeungliangBrowserCheckIn,
  AUTO_CHECKIN_METHOD_IDS.FortyTwoBrowserCheckIn,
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
  AUTO_CHECKIN_METHOD_IDS.ImagePlaygroundBrowserCheckIn,
] as const satisfies readonly CheckInMethodId[]

/**
 * These deployments have an identified check-in contract on their exact
 * account origin. Unrelated family probes cannot establish their status.
 */
export function getPersonalCandidateMethodIds(
  siteUrl?: string,
): CheckInMethodId[] | undefined {
  if (!siteUrl) return undefined
  try {
    const origin = new URL(siteUrl).origin
    const browserSite = [fortyTwo, windhub, ccwu, sudoBug, keungliang].find(
      (site) => site.origin === origin,
    )
    if (browserSite) return [browserSite.methodId]
    if (origin === XINGCHI_CHECKIN_ORIGIN)
      return [AUTO_CHECKIN_METHOD_IDS.XingchiDailyCheckIn]
    if (AGENT_ROUTER_ORIGINS.some((candidate) => candidate === origin))
      return [AUTO_CHECKIN_METHOD_IDS.AgentRouterLoginCheckIn]
    return undefined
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
