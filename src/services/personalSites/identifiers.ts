/**
 * Persisted and on-the-wire identifiers of the owner's personal sites, spread
 * into the shared identifier registries.
 *
 * IMPORTANT: `accountSiteDefinitions/identifiers.ts` imports this module by
 * relative path and `wxt.config.ts` evaluates it before aliases resolve, so it
 * must stay free of imports.
 */
export const PERSONAL_SITE_TYPES = {
  WINDHUB: "windhub",
  WISART: "wisart",
  PIPI: "pipi",
  XIAOBAI_BROWSER: "xiaobai-browser",
  FENGWIND_WELFARE: "fengwind-welfare",
  LUCKYG: "luckyg",
  DDCAT: "ddcat",
  SONGBEY: "songbey",
  FLOWREALM: "flowrealm",
  LUPI: "lupi",
} as const

export type PersonalSiteType =
  (typeof PERSONAL_SITE_TYPES)[keyof typeof PERSONAL_SITE_TYPES]

export const PERSONAL_AUTO_CHECKIN_METHOD_IDS = {
  WindhubBrowserCheckIn: "windhub:browser-checkin",
  WisArtBrowserCheckIn: "wisart:browser-checkin",
  PipiBrowserCheckIn: "pipi:browser-checkin",
  XiaobaiBrowserCheckIn: "xiaobai-browser:daily-checkin",
  FengwindBrowserCheckIn: "fengwind-welfare:daily-checkin",
  LuckyGFreeDraw: "luckyg:free-draw",
  DdcatBrowserCheckIn: "ddcat:browser-checkin",
  SongbeyBrowserCheckIn: "songbey:browser-checkin",
  FlowRealmBrowserCheckIn: "flowrealm:browser-checkin",
  LupiBrowserCheckIn: "lupi:browser-checkin",
  ImagePlaygroundBrowserCheckIn: "image-playground:browser-checkin",
  FortyTwoBrowserCheckIn: "42-api:browser-checkin",
  CcwuBrowserCheckIn: "ccwu:browser-checkin",
  SudoBugBrowserCheckIn: "sudobug:browser-checkin",
  KeungliangBrowserCheckIn: "keungliang:browser-checkin",
  LoxoDailyCheckIn: "loxo:daily-checkin",
  HuanBrowserCheckIn: "huan:browser-checkin",
} as const

export type PersonalCheckInMethodId =
  (typeof PERSONAL_AUTO_CHECKIN_METHOD_IDS)[keyof typeof PERSONAL_AUTO_CHECKIN_METHOD_IDS]

export const PERSONAL_RUNTIME_ACTION_IDS = {
  ContentImageRewardReady: "content:image-reward-ready",
  ContentInspectImageReward: "content:inspect-image-reward",
  ContentClaimImageReward: "content:claim-image-reward",
  ContentImportImageRewardSession: "content:import-image-reward-session",
  ContentRunPersonalSiteCheckin: "runPersonalSiteCheckin",
  ContentPersonalSiteCheckinReady: "personalSiteCheckinReady",
} as const
