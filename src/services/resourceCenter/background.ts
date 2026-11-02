import { accountQueries } from "~/services/accounts/accountStorage/accountQueries"
import { createAlarm, onAlarm } from "~/utils/browser/alarms"

import {
  deliverCenterOutbox,
  queueAccountObservations,
  readCenterOutbox,
} from "./outbox"

const alarm = "ai-resource-center-delivery"
/** Registers wake-up delivery before reading configured account observations. */
export async function initializeResourceCenter() {
  onAlarm((info) => {
    if (info.name === alarm) void deliverCenterOutbox()
  })
  if (!(await readCenterOutbox()).config.enabled) return
  await createAlarm(alarm, { periodInMinutes: 1 })
  await queueAccountObservations(await accountQueries.getAllAccountsOrThrow())
  await deliverCenterOutbox()
}
