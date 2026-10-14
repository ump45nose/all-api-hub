# Local account recovery — 2026-10-14

## Goal and scope

Recover the accounts hidden after the 4.4.0 refresh without deleting either
Chrome storage namespace or replacing the browser profile. Keep credentials
and raw storage outside Git; expose only counts and extension identifiers.

## Cause established from local evidence

The two unpacked extensions point to the same physical directory with different
path spelling: `Code/github/…` and `Code/Github/…`. Their IDs match Chrome's
SHA-256-derived path IDs. The original ID is
`iickilfklhilfjgkbahphemdhdakbmkh`; the current enabled ID is
`fgdeelmeoibjlbipifgkblbklhlnhkmh`. Chrome stores their data separately.
The old extension is disabled, and its original local database remains present.
No account-storage schema deletion was found in the 4.4.0 merge.

## Recovery prepared

- Read-only private snapshots of both local extension databases and the disabled
  store edition were saved outside the repository, under
  `~/Library/Application Support/AllAPIHub-Recovery/20261014-161005/`.
  Snapshot directories are mode 700 and files are mode 600.
- The original local namespace contains 77 accounts and 5 bookmarks. The enabled
  namespace has 7 seeded browser check-in accounts. All seven match original
  accounts by origin, user identity and site type; none are unique additions.
- A standard V4 backup was reconstructed with the original 77 accounts,
  bookmarks, tags, preferences, feature guidance, empty channel snapshot and
  empty credential-profile collection. Existing account credentials remain
  private in that local file.
- The actual production `parseBackupSummary` accepted the file and all sections.
- The selected import must use account replacement to restore the 77-account
  collection without retaining seven duplicate seeded records. This is reversible
  using the private current-namespace snapshot. Preferences should be restored;
  empty profiles/channels can keep the default merge selection.

## Status and verification

Prepared file:
`~/Library/Application Support/AllAPIHub-Recovery/20261014-161005/all-api-hub-recovered-backup.json`.
The user allowed restoration. Native UI access was interrupted by concurrent
Chrome page changes. Direct binding to the extension page was explicitly rejected
by the browser URL policy (HTTP/HTTPS only, no alternate-surface workaround).
The agent stopped browser actions and handed the final local import to the user.

Pending acceptance: successful import, account total 77, bookmark total 5,
original tags/preferences, no duplicate entries. Recovery is not complete yet.

## Future refresh acceptance

Before replacing a package, read the active extension's ID and exact registered
load path. Retain that identity and path spelling. After reloading, verify the
same ID and account count. A build-directory backup does not back up Chrome data;
actual extension data must be preserved separately for a risky identity migration.
