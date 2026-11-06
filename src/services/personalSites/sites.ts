import { AUTO_CHECKIN_METHOD_IDS } from "~/constants/checkIn"
import { SITE_TYPES } from "~/services/accountSiteDefinitions/identifiers"

/**
 * Per-site facts shared by the personal registrations, the check-in code that
 * runs in each site's signed-in page and the one-time account migrations.
 */
export const PERSONAL_BROWSER_CHECKIN_SITES = {
  // The owner's deployment of the shared WONG site type.
  wong: {
    siteType: SITE_TYPES.WONG_GONGYI,
    origin: "https://wzw.pp.ua",
    checkInPath: "/console/topup",
  },
  windhub: {
    siteType: SITE_TYPES.WINDHUB,
    methodId: AUTO_CHECKIN_METHOD_IDS.WindhubBrowserCheckIn,
    displayName: "Windhub",
    origin: "https://windhub.cc",
    checkInPath: "/console/personal",
  },
  wisart: {
    siteType: SITE_TYPES.WISART,
    methodId: AUTO_CHECKIN_METHOD_IDS.WisArtBrowserCheckIn,
    displayName: "智画创",
    origin: "https://wisart.kuaileshifu.com",
    checkInPath: "/#/checkin",
  },
  pipi: {
    siteType: SITE_TYPES.PIPI,
    methodId: AUTO_CHECKIN_METHOD_IDS.PipiBrowserCheckIn,
    displayName: "皮皮智绘",
    origin: "https://img.pipiwangcom.com",
    checkInPath: "/",
  },
  xiaobai: {
    siteType: SITE_TYPES.XIAOBAI_BROWSER,
    methodId: AUTO_CHECKIN_METHOD_IDS.XiaobaiBrowserCheckIn,
    displayName: "小白Code 浏览器签到",
    origin: "https://token.dialoguedui.com",
    checkInPath: "/custom/checkin_bonus_user",
  },
  fengwind: {
    siteType: SITE_TYPES.FENGWIND_WELFARE,
    methodId: AUTO_CHECKIN_METHOD_IDS.FengwindBrowserCheckIn,
    displayName: "Fengwind API 福利站",
    // The deployment's real DNS name; `api-welfare.fengwind.com` does not resolve.
    origin: "https://api-welfalre.fengwind.com",
    checkInPath: "/",
  },
  luckyg: {
    siteType: SITE_TYPES.LUCKYG,
    methodId: AUTO_CHECKIN_METHOD_IDS.LuckyGFreeDraw,
    displayName: "luckyg 免费转盘",
    origin: "https://luckyg.131518.xyz",
    checkInPath: "/lottery",
  },
  ddcat: {
    siteType: SITE_TYPES.DDCAT,
    methodId: AUTO_CHECKIN_METHOD_IDS.DdcatBrowserCheckIn,
    displayName: "影策（演示站）",
    origin: "https://ddcat.pronhubcn.com",
    checkInPath: "/",
  },
} as const

export const PERSONAL_IMAGE_REWARD_SITES = {
  songbey: {
    siteType: SITE_TYPES.SONGBEY,
    methodId: AUTO_CHECKIN_METHOD_IDS.SongbeyBrowserCheckIn,
    displayName: "Songbey 生图",
    origin: "https://draw.songbey.com",
    checkInPath: "/",
  },
  flowrealm: {
    siteType: SITE_TYPES.FLOWREALM,
    methodId: AUTO_CHECKIN_METHOD_IDS.FlowRealmBrowserCheckIn,
    displayName: "流光绘境",
    origin: "https://images.aihappy.indevs.in",
    checkInPath: "/#/profile",
  },
  lupi: {
    siteType: SITE_TYPES.LUPI,
    methodId: AUTO_CHECKIN_METHOD_IDS.LupiBrowserCheckIn,
    displayName: "噜皮生图",
    origin: "https://image.mlgb7.com",
    checkInPath: "/account",
  },
} as const
