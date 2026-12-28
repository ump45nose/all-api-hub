/**
 * Process-local ownership of temporary check-in tabs opened through the local
 * trusted browser tool. Keys are the numeric Chrome ids returned to the normal
 * extension lifecycle; values are the tool's own ids for the exact new task
 * tabs. This is not persisted and never maps a pre-existing user tab.
 */
const ownedTabs = new Map<number, string>()

/** Associates only the freshly created numeric task tab with its trusted id. */
export function registerTrustedTaskTab(
  tabId: number,
  trustedTaskTabId: string,
) {
  ownedTabs.set(tabId, trustedTaskTabId)
}

/** Returns the trusted task id only for a task tab this run created. */
export function getTrustedTaskTabId(tabId: number): string | undefined {
  return ownedTabs.get(tabId)
}

/** Forgets an owned task tab when its lifecycle releases or closes it. */
export function unregisterTrustedTaskTab(tabId: number): void {
  ownedTabs.delete(tabId)
}
