import { importImageRewardAccounts } from "~/services/checkin/imageRewards/accountMigration"
import { seedPersonalCheckinSiteAccounts } from "~/services/checkin/personalGroup/accountMigration"
import { initializeResourceCenter } from "~/services/resourceCenter/background"
import { createLogger } from "~/utils/core/logger"

const logger = createLogger("BackgroundServicesInit")

/** Personal-layer steps of background service initialization. */
export const personalStartup = {
  /** Must start with the alarm schedulers, before initialization first awaits, so MV3 wake-up alarms reach its listener. */
  initializeSchedulers() {
    return initializeResourceCenter()
  },
  /**
   * Best-effort personal account migrations; both retry on the next startup
   * until they record completion, so a failure must not abort initialization.
   */
  async migrateAccounts() {
    await seedPersonalCheckinSiteAccounts().catch((error) => {
      logger.warn("Personal check-in account seeding failed", error)
    })
    await importImageRewardAccounts().catch((error) => {
      logger.warn("Personal check-in site account migration failed", error)
    })
  },
}
