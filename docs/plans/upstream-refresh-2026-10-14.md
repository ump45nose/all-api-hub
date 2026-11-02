# Local extension upstream refresh — 2026-10-14

## Scope

Update the existing customized All API Hub checkout from official 4.3.0 to
main `4321695e7c8229fc92c132b432a1f11973f08b5a` (4.4.0, 19 commits).
Preserve the personalized check-in integrations and the existing Chrome load
directory. No account, profile, credential or remote contribution writes are
part of this update.

## Decisions

- Reuse `all-api-hub-refresh` and `feat/personal-checkin-refresh-20261010`.
  Its tracked checkout was clean before merging. Existing local evidence and
  the original checkout are preserved.
- Resolve nine conflicts by retaining official features and the local site
  registrations. Use official `allowSessionProbe` routing in local callers.
- Retain the native dashboard refresh lock, adopt official slow-response
  behavior, and remove the old eight-second abort.
- Retain the local no-repeat methods and include official Hiyo and Clawhud.
- Add optional `AAH_TEST_MAX_WORKERS` for current local validation. Default
  validation and CI behavior stay as configured upstream. Two-worker reruns
  resolved the observed UI timeouts without changing assertions or deadlines.

## Acceptance

- The official main commit is an ancestor of the final local commit.
- Merge conflicts are resolved and the tracked checkout is clean.
- Relevant account/check-in tests and TypeScript checks pass.
- Normal Git hooks pass, including native browser permission warnings.
- Production Chrome build and CSS checks pass; deployed entrypoint hashes
  match the build and the manifest reports 4.4.0.
- The old 4.3.0 package is backed up; the existing extension load path is used.
- The user reloads the local extension to activate the update. Production
  account actions and fresh reward claims are not tested by this update.

## Progress and evidence

- Official main fetched and nine conflicts resolved.
- Relevant account/check-in tests passed: 1,288 tests plus the updated three-case
  dashboard-lock file. Final source/test TypeScript compile and Chrome build
  passed; CSS layout utility checks passed.
- Initial staged checks passed 201 test files, localization, colors and
  typography, then required a missing Playwright Chromium installation.
- Node 26 installer stalled during extraction; task-local Node 24 installed the
  browser. The default Node installation was not changed.
- Broad hook reruns encountered scattered UI timeouts. All nine affected files
  passed with two workers: 212 tests in 59 seconds. Final normal hooks passed
  with this concurrency setting (201 test files, all staged checks, and two
  Chromium E2E checks including native permission warnings).
- Source merge commit: `a561647e0482184592aa140caff54b47374faba1`; official main is an ancestor.
- Final TypeScript compile passed after the local concurrency configuration.
- Installed 4.3.0 backup: `/Users/sm5145/WorkSpace/Code/Github/all-api-hub/dist/all-api-hub-personal-chrome.backup-20261014-140238`.
- Deployed production 4.4.0 to the original `all-api-hub/dist/all-api-hub-personal-chrome`
  directory. Five entrypoint SHA-256 comparisons and deployed CSS checks passed.
- Pending: user reload of the local extension. No production account actions or
  fresh reward claims were exercised in this update.

Local logs and redacted details: `.scratch/upstream-refresh-20261014/spec.md`
and `/tmp/aah-20261014-*.log`. These are not account exports.

## Post-refresh account incident

The user reported missing accounts. Investigation found a second unpacked ID
caused by `Github` versus `github` load-path spelling. The original 77 accounts
and 5 bookmarks remain in the disabled original ID; the enabled ID has only
7 seeded accounts. Disk/build validation did not verify identity continuity.
See `account-data-recovery-2026-10-14.md`; local recovery is prepared and final
user import/readback is pending because extension-page browser actions are blocked.
