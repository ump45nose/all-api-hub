import { AUTO_CHECKIN_METHOD_IDS } from "~/constants/checkIn"
import {
  PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES,
  type ProductAnalyticsAutoCheckinMethodCategory,
} from "~/services/productAnalytics/contracts"

import type { PersonalCheckInMethodId } from "./identifiers"

export const PERSONAL_AUTO_CHECKIN_METHOD_CATEGORIES = {
  [AUTO_CHECKIN_METHOD_IDS.HuanBrowserCheckIn]: "compatibility",
  [AUTO_CHECKIN_METHOD_IDS.LoxoDailyCheckIn]: "strict_readback",
  [AUTO_CHECKIN_METHOD_IDS.CcwuBrowserCheckIn]:
    PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES.Compatibility,
  [AUTO_CHECKIN_METHOD_IDS.KeungliangBrowserCheckIn]:
    PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES.Compatibility,
  [AUTO_CHECKIN_METHOD_IDS.FortyTwoBrowserCheckIn]:
    PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES.Compatibility,
  [AUTO_CHECKIN_METHOD_IDS.WisArtBrowserCheckIn]:
    PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES.Compatibility,
  [AUTO_CHECKIN_METHOD_IDS.PipiBrowserCheckIn]:
    PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES.Compatibility,
  [AUTO_CHECKIN_METHOD_IDS.XiaobaiBrowserCheckIn]:
    PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES.Compatibility,
  [AUTO_CHECKIN_METHOD_IDS.FengwindBrowserCheckIn]:
    PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES.Compatibility,
  [AUTO_CHECKIN_METHOD_IDS.DdcatBrowserCheckIn]:
    PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES.Compatibility,
  [AUTO_CHECKIN_METHOD_IDS.SongbeyBrowserCheckIn]:
    PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES.StrictReadback,
  [AUTO_CHECKIN_METHOD_IDS.FlowRealmBrowserCheckIn]:
    PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES.StrictReadback,
  [AUTO_CHECKIN_METHOD_IDS.LupiBrowserCheckIn]:
    PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES.StrictReadback,
  [AUTO_CHECKIN_METHOD_IDS.ImagePlaygroundBrowserCheckIn]:
    PRODUCT_ANALYTICS_AUTO_CHECKIN_METHOD_CATEGORIES.StrictReadback,
} as const satisfies Record<
  PersonalCheckInMethodId,
  ProductAnalyticsAutoCheckinMethodCategory
>
