import { AUTO_CHECKIN_METHOD_IDS } from "~/constants/checkIn"
import type { AutoCheckinProvider } from "~/services/checkin/autoCheckin/providers/contracts"
import { loxoProvider } from "~/services/checkin/autoCheckin/providers/loxo"
import { createPersonalBrowserProvider } from "~/services/checkin/autoCheckin/providers/personalBrowser"
import { createImageRewardProvider } from "~/services/checkin/imageRewards/provider"
import { PERSONAL_CHECKIN_SITES } from "~/services/checkin/personalGroup/siteActions"

import type { PersonalCheckInMethodId } from "./identifiers"

export const PERSONAL_AUTO_CHECKIN_PROVIDERS = {
  [AUTO_CHECKIN_METHOD_IDS.HuanBrowserCheckIn]: createPersonalBrowserProvider(
    PERSONAL_CHECKIN_SITES.Huan,
  ),
  [AUTO_CHECKIN_METHOD_IDS.LoxoDailyCheckIn]: loxoProvider,
  [AUTO_CHECKIN_METHOD_IDS.CcwuBrowserCheckIn]: createPersonalBrowserProvider(
    PERSONAL_CHECKIN_SITES.Ccwu,
  ),
  [AUTO_CHECKIN_METHOD_IDS.SudoBugBrowserCheckIn]:
    createPersonalBrowserProvider(PERSONAL_CHECKIN_SITES.SudoBug),
  [AUTO_CHECKIN_METHOD_IDS.KeungliangBrowserCheckIn]:
    createPersonalBrowserProvider(PERSONAL_CHECKIN_SITES.Keungliang),
  [AUTO_CHECKIN_METHOD_IDS.FortyTwoBrowserCheckIn]:
    createPersonalBrowserProvider(PERSONAL_CHECKIN_SITES.FortyTwo),
  [AUTO_CHECKIN_METHOD_IDS.WindhubBrowserCheckIn]:
    createPersonalBrowserProvider(PERSONAL_CHECKIN_SITES.Windhub),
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
  [AUTO_CHECKIN_METHOD_IDS.SongbeyBrowserCheckIn]:
    createImageRewardProvider("songbey"),
  [AUTO_CHECKIN_METHOD_IDS.FlowRealmBrowserCheckIn]:
    createImageRewardProvider("flowrealm"),
  [AUTO_CHECKIN_METHOD_IDS.LupiBrowserCheckIn]:
    createImageRewardProvider("lupi"),
  [AUTO_CHECKIN_METHOD_IDS.ImagePlaygroundBrowserCheckIn]:
    createImageRewardProvider("imagePlayground"),
} as const satisfies Record<PersonalCheckInMethodId, AutoCheckinProvider>
