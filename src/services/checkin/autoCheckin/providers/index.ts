import { AUTO_CHECKIN_METHOD_IDS } from "~/constants/checkIn"
import { agentRouterProvider } from "~/services/checkin/autoCheckin/providers/agentrouter"
import { newApiProvider } from "~/services/checkin/autoCheckin/providers/newApi"
import { createPersonalBrowserProvider } from "~/services/checkin/autoCheckin/providers/personalBrowser"
import { sub2apiProProvider } from "~/services/checkin/autoCheckin/providers/sub2apiPro"
import { voApiV2Provider } from "~/services/checkin/autoCheckin/providers/voapiV2"
import { createImageRewardProvider } from "~/services/checkin/imageRewards/provider"
import { PERSONAL_CHECKIN_SITES } from "~/services/checkin/personalGroup/siteActions"
import type { CheckInMethodId } from "~/types/checkIn"

import { aiRouterProvider } from "./aiRouter"
import { anyrouterProvider } from "./anyrouter"
import { baiApiProvider } from "./baiApi"
import { clawhudProvider } from "./clawhud"
import type { AutoCheckinProvider } from "./contracts"
import { daiguaProvider } from "./daigua"
import { dayaProvider } from "./daya"
import { denxioProvider } from "./denxio"
import { emRankProvider } from "./emrank"
import { freeApiProvider } from "./freeApi"
import { geniusProgrammerProvider } from "./geniusProgrammer"
import { hiyoProvider } from "./hiyo"
import { nexavlinksProvider } from "./nexavlinks"
import { pmApiProvider } from "./pmapi"
import {
  AUTO_CHECKIN_METHOD_DEFINITIONS,
  createAutoCheckinMethodRegistry,
} from "./registry"
import { relayForProvider } from "./relayfor"
import { sidruneProvider } from "./sidrune"
import { toolcodeProvider } from "./toolcode"
import { veloeraProvider } from "./veloera"
import { wongGongyiProvider } from "./wong"
import { xiaobaiCodeProvider } from "./xiaobaiCode"
import { xiaoenProvider } from "./xiaoen"

const PROVIDER_BY_METHOD_ID = {
  [AUTO_CHECKIN_METHOD_IDS.SidruneDailyCheckIn]: sidruneProvider,
  [AUTO_CHECKIN_METHOD_IDS.XiaoenDailyCheckIn]: xiaoenProvider,
  [AUTO_CHECKIN_METHOD_IDS.SongbeyBrowserCheckIn]:
    createImageRewardProvider("songbey"),
  [AUTO_CHECKIN_METHOD_IDS.FlowRealmBrowserCheckIn]:
    createImageRewardProvider("flowrealm"),
  [AUTO_CHECKIN_METHOD_IDS.LupiBrowserCheckIn]:
    createImageRewardProvider("lupi"),
  [AUTO_CHECKIN_METHOD_IDS.WindhubBrowserCheckIn]:
    createPersonalBrowserProvider(PERSONAL_CHECKIN_SITES.Windhub),
  [AUTO_CHECKIN_METHOD_IDS.AgentRouterLoginCheckIn]: agentRouterProvider,
  [AUTO_CHECKIN_METHOD_IDS.AnyrouterDailyCheckIn]: anyrouterProvider,
  [AUTO_CHECKIN_METHOD_IDS.VeloeraDailyCheckIn]: veloeraProvider,
  [AUTO_CHECKIN_METHOD_IDS.WongGongyiDailyCheckIn]: wongGongyiProvider,
  [AUTO_CHECKIN_METHOD_IDS.NewApiDailyCheckIn]: newApiProvider,
  [AUTO_CHECKIN_METHOD_IDS.VoApiV2DailyCheckIn]: voApiV2Provider,
  [AUTO_CHECKIN_METHOD_IDS.Sub2ApiProDailyCheckIn]: sub2apiProProvider,
  [AUTO_CHECKIN_METHOD_IDS.GeniusProgrammerDailyCheckIn]:
    geniusProgrammerProvider,
  [AUTO_CHECKIN_METHOD_IDS.DenxioDailyCheckIn]: denxioProvider,
  [AUTO_CHECKIN_METHOD_IDS.XiaobaiCodeDailyCheckIn]: xiaobaiCodeProvider,
  [AUTO_CHECKIN_METHOD_IDS.WisArtBrowserCheckIn]: createPersonalBrowserProvider(
    PERSONAL_CHECKIN_SITES.WisArt,
  ),
  [AUTO_CHECKIN_METHOD_IDS.PipiBrowserCheckIn]: createPersonalBrowserProvider(
    PERSONAL_CHECKIN_SITES.Pipi,
  ),
  [AUTO_CHECKIN_METHOD_IDS.XiaobaiBrowserCheckIn]:
    createPersonalBrowserProvider(PERSONAL_CHECKIN_SITES.XiaoBai),
  [AUTO_CHECKIN_METHOD_IDS.FengwindBrowserCheckIn]:
    createPersonalBrowserProvider(PERSONAL_CHECKIN_SITES.Fengwind),
  [AUTO_CHECKIN_METHOD_IDS.LuckyGFreeDraw]: createPersonalBrowserProvider(
    PERSONAL_CHECKIN_SITES.LuckyG,
  ),
  [AUTO_CHECKIN_METHOD_IDS.DdcatBrowserCheckIn]: createPersonalBrowserProvider(
    PERSONAL_CHECKIN_SITES.Ddcat,
  ),
  [AUTO_CHECKIN_METHOD_IDS.AiRouterDailyCheckIn]: aiRouterProvider,
  [AUTO_CHECKIN_METHOD_IDS.ToolcodeDailyCheckIn]: toolcodeProvider,
  [AUTO_CHECKIN_METHOD_IDS.HiyoDailyCheckIn]: hiyoProvider,
  [AUTO_CHECKIN_METHOD_IDS.ClawhudDailyCheckIn]: clawhudProvider,
  [AUTO_CHECKIN_METHOD_IDS.DaiguaDailyCheckIn]: daiguaProvider,
  [AUTO_CHECKIN_METHOD_IDS.FreeApiDailyCheckIn]: freeApiProvider,
  [AUTO_CHECKIN_METHOD_IDS.NexaVlinksDailyCheckIn]: nexavlinksProvider,
  [AUTO_CHECKIN_METHOD_IDS.EmrankDailyCheckIn]: emRankProvider,
  [AUTO_CHECKIN_METHOD_IDS.RelayForDailyCheckIn]: relayForProvider,
  [AUTO_CHECKIN_METHOD_IDS.DayaDailyCheckIn]: dayaProvider,
  [AUTO_CHECKIN_METHOD_IDS.PmApiDailyCheckIn]: pmApiProvider,
  [AUTO_CHECKIN_METHOD_IDS.BaiApiDailyCheckIn]: baiApiProvider,
} as const satisfies Record<CheckInMethodId, AutoCheckinProvider>

export const autoCheckinMethodRegistry = createAutoCheckinMethodRegistry(
  Object.values(AUTO_CHECKIN_METHOD_DEFINITIONS).map((definition) => ({
    id: definition.id,
    siteTypes: definition.siteTypes,
    ...("origins" in definition ? { origins: definition.origins } : {}),
    ...("excludedOrigins" in definition
      ? { excludedOrigins: definition.excludedOrigins }
      : {}),
    provider: PROVIDER_BY_METHOD_ID[definition.id],
    compatibilityRegistration: definition.newAccountCompatibility,
  })),
)
