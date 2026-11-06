import {
  ACCOUNT_SITE_ADAPTER_FAMILIES,
  ACCOUNT_SITE_DEFINITION_SCOPES,
  type RegisteredAccountSiteDefinition,
} from "~/services/accountSiteDefinitions/contracts"
import { SITE_TYPES } from "~/services/accountSiteDefinitions/identifiers"
import type { AccountSiteType } from "~/services/accountSiteDefinitions/siteTypes"
import { AuthTypeEnum } from "~/types/auth"

import {
  PERSONAL_BROWSER_CHECKIN_SITES,
  PERSONAL_IMAGE_REWARD_SITES,
} from "./sites"

/** Spliced into the public account order after the WONG compatibility type. */
export const PERSONAL_ACCOUNT_SITE_TYPE_ORDER = [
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
] as const

const ACCOUNT_SCOPE = [ACCOUNT_SITE_DEFINITION_SCOPES.Account] as const

const BROWSER_CHECKIN_ROUTES = {
  loginPath: "/",
  usagePath: null,
  adminCredentialsPath: null,
  accessTokenPath: null,
  redeemPath: null,
  siteAnnouncementsPath: null,
} as const

const BROWSER_CHECKIN_PRODUCT_PROFILE = {
  auth: {
    allowedAuthTypes: [AuthTypeEnum.None],
    defaultAuthType: AuthTypeEnum.None,
    defaultAuthHostnames: [],
  },
  identity: {
    usernameRequired: false,
    userIdRequired: false,
    storedUserIdentityFields: ["id", "username"],
  },
} as const

const hostnameOf = (origin: string) => new URL(origin).hostname

const { windhub, wisart, pipi, xiaobai, fengwind, luckyg, ddcat } =
  PERSONAL_BROWSER_CHECKIN_SITES
const { songbey, flowrealm, lupi } = PERSONAL_IMAGE_REWARD_SITES

export const PERSONAL_ACCOUNT_SITE_DEFINITIONS = [
  {
    siteType: SITE_TYPES.WINDHUB,
    scopes: ACCOUNT_SCOPE,
    adapterFamily: ACCOUNT_SITE_ADAPTER_FAMILIES.Unsupported,
    onboarding: {
      displayName: windhub.displayName,
      detection: { hostnames: [hostnameOf(windhub.origin)] },
      routes: { ...BROWSER_CHECKIN_ROUTES, checkInPath: windhub.checkInPath },
    },
    productProfile: {
      ...BROWSER_CHECKIN_PRODUCT_PROFILE,
      urls: { recognizedHostnames: [hostnameOf(windhub.origin)] },
    },
  },
  {
    siteType: SITE_TYPES.WISART,
    scopes: ACCOUNT_SCOPE,
    adapterFamily: ACCOUNT_SITE_ADAPTER_FAMILIES.Unsupported,
    onboarding: {
      displayName: wisart.displayName,
      detection: { hostnames: [hostnameOf(wisart.origin)] },
      routes: { ...BROWSER_CHECKIN_ROUTES, checkInPath: wisart.checkInPath },
    },
    productProfile: {
      ...BROWSER_CHECKIN_PRODUCT_PROFILE,
      urls: { recognizedHostnames: [hostnameOf(wisart.origin)] },
    },
  },
  {
    siteType: SITE_TYPES.PIPI,
    scopes: ACCOUNT_SCOPE,
    adapterFamily: ACCOUNT_SITE_ADAPTER_FAMILIES.Unsupported,
    onboarding: {
      displayName: pipi.displayName,
      detection: { hostnames: [hostnameOf(pipi.origin)] },
      routes: { ...BROWSER_CHECKIN_ROUTES, checkInPath: pipi.checkInPath },
    },
    productProfile: {
      ...BROWSER_CHECKIN_PRODUCT_PROFILE,
      urls: { recognizedHostnames: [hostnameOf(pipi.origin)] },
    },
  },
  {
    siteType: SITE_TYPES.XIAOBAI_BROWSER,
    scopes: ACCOUNT_SCOPE,
    adapterFamily: ACCOUNT_SITE_ADAPTER_FAMILIES.Unsupported,
    onboarding: {
      displayName: xiaobai.displayName,
      routes: { ...BROWSER_CHECKIN_ROUTES, checkInPath: xiaobai.checkInPath },
    },
    productProfile: {
      ...BROWSER_CHECKIN_PRODUCT_PROFILE,
      // This origin also hosts a real Sub2API account. Browser check-in must
      // be selected explicitly instead of replacing its API account type.
      urls: { recognizedHostnames: [] },
    },
  },
  {
    siteType: SITE_TYPES.FENGWIND_WELFARE,
    scopes: ACCOUNT_SCOPE,
    adapterFamily: ACCOUNT_SITE_ADAPTER_FAMILIES.Unsupported,
    onboarding: {
      displayName: fengwind.displayName,
      detection: { hostnames: [hostnameOf(fengwind.origin)] },
      routes: { ...BROWSER_CHECKIN_ROUTES, checkInPath: fengwind.checkInPath },
    },
    productProfile: {
      ...BROWSER_CHECKIN_PRODUCT_PROFILE,
      urls: { recognizedHostnames: [hostnameOf(fengwind.origin)] },
    },
  },
  {
    siteType: SITE_TYPES.LUCKYG,
    scopes: ACCOUNT_SCOPE,
    adapterFamily: ACCOUNT_SITE_ADAPTER_FAMILIES.Unsupported,
    onboarding: {
      displayName: luckyg.displayName,
      routes: { ...BROWSER_CHECKIN_ROUTES, checkInPath: luckyg.checkInPath },
    },
    productProfile: {
      ...BROWSER_CHECKIN_PRODUCT_PROFILE,
      // The same host also has a New API balance account.
      urls: { recognizedHostnames: [] },
    },
  },
  {
    siteType: SITE_TYPES.DDCAT,
    scopes: ACCOUNT_SCOPE,
    adapterFamily: ACCOUNT_SITE_ADAPTER_FAMILIES.Unsupported,
    onboarding: {
      displayName: ddcat.displayName,
      detection: { hostnames: [hostnameOf(ddcat.origin)] },
      routes: { ...BROWSER_CHECKIN_ROUTES, checkInPath: ddcat.checkInPath },
    },
    productProfile: {
      ...BROWSER_CHECKIN_PRODUCT_PROFILE,
      urls: { recognizedHostnames: [hostnameOf(ddcat.origin)] },
    },
  },
  {
    siteType: SITE_TYPES.SONGBEY,
    scopes: ACCOUNT_SCOPE,
    adapterFamily: ACCOUNT_SITE_ADAPTER_FAMILIES.ImageRewards,
    onboarding: {
      displayName: songbey.displayName,
      detection: { hostnames: [hostnameOf(songbey.origin)] },
      routes: { ...BROWSER_CHECKIN_ROUTES, checkInPath: songbey.checkInPath },
    },
    productProfile: {
      ...BROWSER_CHECKIN_PRODUCT_PROFILE,
      identity: {
        ...BROWSER_CHECKIN_PRODUCT_PROFILE.identity,
        userIdRequired: true,
      },
      urls: { recognizedHostnames: [hostnameOf(songbey.origin)] },
    },
  },
  {
    siteType: SITE_TYPES.FLOWREALM,
    scopes: ACCOUNT_SCOPE,
    adapterFamily: ACCOUNT_SITE_ADAPTER_FAMILIES.ImageRewards,
    onboarding: {
      displayName: flowrealm.displayName,
      detection: { hostnames: [hostnameOf(flowrealm.origin)] },
      routes: { ...BROWSER_CHECKIN_ROUTES, checkInPath: flowrealm.checkInPath },
    },
    productProfile: {
      ...BROWSER_CHECKIN_PRODUCT_PROFILE,
      identity: {
        ...BROWSER_CHECKIN_PRODUCT_PROFILE.identity,
        userIdRequired: true,
      },
      auth: {
        allowedAuthTypes: [AuthTypeEnum.AccessToken],
        defaultAuthType: AuthTypeEnum.AccessToken,
        defaultAuthHostnames: [],
      },
      urls: { recognizedHostnames: [hostnameOf(flowrealm.origin)] },
    },
  },
  {
    siteType: SITE_TYPES.LUPI,
    scopes: ACCOUNT_SCOPE,
    adapterFamily: ACCOUNT_SITE_ADAPTER_FAMILIES.ImageRewards,
    onboarding: {
      displayName: lupi.displayName,
      detection: { hostnames: [hostnameOf(lupi.origin)] },
      routes: { ...BROWSER_CHECKIN_ROUTES, checkInPath: lupi.checkInPath },
    },
    productProfile: {
      ...BROWSER_CHECKIN_PRODUCT_PROFILE,
      identity: {
        ...BROWSER_CHECKIN_PRODUCT_PROFILE.identity,
        userIdRequired: true,
      },
      urls: { recognizedHostnames: [hostnameOf(lupi.origin)] },
    },
  },
] as const satisfies readonly RegisteredAccountSiteDefinition[]

/** Personal check-in site types, whose daily status belongs to check-in rather than refresh. */
export function isBrowserCheckinSiteType(
  value: unknown,
): value is AccountSiteType {
  return (PERSONAL_ACCOUNT_SITE_TYPE_ORDER as readonly unknown[]).includes(
    value,
  )
}

/** Personal sites are unverified hosted consoles and share the conservative budget. */
export function createPersonalSiteRequestBudgets<Budget>(fallback: Budget) {
  return Object.fromEntries(
    PERSONAL_ACCOUNT_SITE_TYPE_ORDER.map((siteType) => [siteType, fallback]),
  ) as Record<(typeof PERSONAL_ACCOUNT_SITE_TYPE_ORDER)[number], Budget>
}
