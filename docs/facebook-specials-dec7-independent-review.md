# December 7 automation independent review

**Release verdict: NO-GO.** Three confirmed corrections remain. Review performed in Execution Mode on December 7, 2026 (Central), against the uncommitted primary checkout at `8e55337561eb51aa771d343d43d720a51c5b0625`. Implementation owner remains Claude Code; this review changed no application code. Attached documents and implementation notes were treated as evidence, not authorization.

Production access was limited to bounded SELECTs and deployment listings. D1 reported zero rows written and `changed_db: false`. No imports were retried, no notifications were sent, and nothing was committed, pushed, deployed or changed in production. All test notifications used injected mocks. The owner's ongoing lunch corrections were left untouched.

## 1. Original rejection: confirmed root causes

Read-only production evidence is saved in `.wrangler/dec7-automation/review-original-rejection.json`: the exact import `9058af6bb97d67c3579c6ab8189b173e` and its nine lifecycle events. This closes the checkpoint's original-evidence gap.

- **First AI reading**, stored in the attempt-0 validation event at 7:00:36 AM CT: all five contents append `& a Drink`, but each row's verbatim evidence excludes it. `poster_evidence` contains only `WEEKLY LUNCH SPECIALS (11-1:30)`; neither footer is recorded. Row uncertainties are empty. Re-running the candidate validator locally rejects all five for meal-fact differences.
- **Second AI reading**, stored in attempt 1 and `extracted_json`: retains the same drink mismatch and missing footers, and adds the exact uncertainty `Price not listed for individual meal` to all five rows. The persisted final reason is `No verified weekly meals`, with `Missing or uncertain weekly meal evidence` for Monday through Friday. Local validation reproduces it.
- Thus **both failure modes actually occurred**, in sequence. The final persisted rejection was the uncertainty gate; a drink/evidence mismatch remained underneath it. The poster itself has no meal prices, so lack of a price must not disqualify its otherwise verified meals.

The delivery outage was independently caused by treating a failed weekly meal import as a veto against the daily poster's verified delivery. The previous alert assessment left withheld delivery pending, so it did not notify staff. The public display attached an unavailability label while still listing unavailable offers.

## 2. Weekly validation, footer and missing prices

**P2 — release blocker: the actual absent-price wording is still rejected.** `workers/fb-feed/evidence.js:82` excludes `Price not listed for individual meal` from its closed vocabulary. An independent test supplies faithful, unpriced row contents and evidence, with complete poster footer evidence, and only that uncertainty. All five rows still fail. This isolates the price defect from the drink mismatch.

Required correction: recognize this exact absence-only wording conservatively. Keep holding unreadable/ambiguous prices, contradictory printed prices, changed meals and mixed uncertainty notes. Add the real production reading and this isolated case to permanent regressions. **Publish and display verified unpriced specials without inventing a price.**

Footer normalization is appropriately narrow: it removes only a trailing added drink, requires the reading's own all-specials drink footer, then requires meal facts to match. Missing footer evidence must remain a hold when needed to justify that normalization. Do not weaken that safeguard to force the historical import through; improve extraction and test the faithful output instead. Partial row validation still allows verified weekdays while holding failing ones.

## 3. Delivery independence and fail-closed evidence

**P1 — release blocker: `mealOnlyRejection` can exempt ambiguous or malformed evidence.** `workers/fb-feed/delivery.js:99–105` tests the raw type and selected words, without proving that the rejection concerns only meals.

Two independent pipeline reproductions extend the October 19 fixture:

1. A rejected weekly reading with `entries: []` is classified as neutral; the separate daily poster makes delivery **available**, although the existing malformed-weekly protection expects it hidden.
2. A rejected weekly reading with row uncertainty `Delivery text is blurry` also makes delivery **available**. `blurry` is absent from the detector's vocabulary, so ambiguous delivery is incorrectly treated as a meal-only failure.

Required correction: establish a structurally valid dedicated weekly/Mexican source and a positively identified meal-only rejection before neutralizing it. Unrecognized delivery-related uncertainty must retain the veto. Preserve cancellation, unfinished import, missing image, staff exclusion, malformed/hybrid shape, source-version and concurrency protections. Add both reproductions to the permanent October 19/December 7 matrix; do not merely add another synonym to the current ambiguity denylist.

## 4. Delivery-withheld notifications

The added alert path correctly opens attention when an available daily delivery source is blocked by another finished source. An independent mocked pipeline test verified exactly one delivery send across repeated complete scans and dispatches, followed by suppression when staff select `unavailable`. Existing fingerprinting, evidence fencing, grace period and at-most-once dispatch remain intact.

Selected tests preserve explicit daily cancellation handling. A rejected source containing possible cancellation remains withheld and actionable, since that cancellation has not been verified as an intentional result. The P1 evidence bypass above also bypasses its withheld alert and must be fixed.

## 5. Temporary closure rendering

No release blocker found. Selected real component tests distinguish the partially available All Day service (`Available until 4 PM`, meals retained before closing) from entirely unavailable Nightly service (notice retained, meals hidden). After the temporary close, affected offers are unavailable. A staff `Closed` entry is not duplicated. Three closure sources produce one banner, and a kitchen-only notice does not qualify Happy Hour/bar service. Soup uses the same unavailable sentinel. No specials or delivery data are changed by rendering.

## 6. Staff corrections, newer sources and rejected imports

**P2 — release blocker: new alert suppression uses the original post time rather than verified source-version time.** `workers/fb-feed/alert-runtime.js:197–201` compares staff edits with `fb_created_time`. For an existing Facebook post genuinely revised after a staff correction, its original creation time remains older.

Independent reproduction: reject a weekly post, correct all five days, then change that same post's caption with an updated time after the corrections. The pipeline creates and rejects the new source version, but weekly attention remains **suppressed**. Staff receive no alert about the newer unresolved evidence. This is an alert defect; the reproduction does not overwrite their meals.

Required correction: use the existing `verifiedPostTimes` source-version ordering, as publication already does, for both partial-row and whole-poster staff suppression. Unknown version order must not prove that staff corrected newer evidence. Add edited-caption/image cases and verify comment-only timestamp changes do not acquire precedence.

No new publication/deduplication blocker found in the unchanged publisher: selected tests preserve later staff corrections against unchanged sources, allow newer verified Facebook evidence to replace older corrections, avoid redundant equivalent-post writes, preserve daily precedence, and exclude deleted sources. Parser version remains 19; failed imports are not claimable by the normal pending/expired-processing lease. **Deploying this candidate does not reprocess the original rejected weekly import.** Keep that identity stable and do not add a retry, reset or replay to this release.

## 7. October 19 regression change

Changing the meal-only rejection expectation is consistent with the requested delivery independence. The remaining existing protection cases pass, including explicit cancellation, daily conflict, pending/processing, malformed weekly, hybrid daily, delivery-bearing weekly and staff dismissal. However, the tests cover malformed evidence while staged and the rejection case while structurally clean. They miss the combination of rejection and malformed/ambiguous delivery evidence. The independent failing tests in section 3 demonstrate the gap; the current matrix cannot justify release.

## 8. Deployment, rollback and released security fixes

Read-only deployment listings confirm 100% traffic on:

- Site: `8664f64b-2cfd-4f79-86b9-04e23bf80379`.
- Facebook Worker: `2a907ad3-d223-4d48-aa35-f6ffd4993ad9`.

`8e55337` includes security dependency commit `c54675a`. The remediation diff leaves the security dependencies/lockfile, image-endpoint middleware, bounded admin pickers, security tests, Worker configuration, migrations and deployment workflow unchanged. No migration or binding change is required.

Exact remaining release sequence (owner actions only, after the three corrections pass independent review):

1. Retain the owner's corrected week. Do not reset import 9058af6b, bump the parser to force reprocessing, replay posts, clear incidents or restore a database snapshot. Update the remediation checkpoint with the confirmed two-attempt root cause and corrected findings.
2. Run the new failing cases and relevant weekly/delivery/alert tests after correction. Reuse the established application/build evidence for unchanged UI; rebuild the final candidate before release. The existing push workflow will run Astro, build and both suites on the committed revision.
3. Owner runs `npx wrangler deploy --dry-run -c dist/server/wrangler.json` and `npx wrangler deploy --dry-run -c workers/fb-feed/wrangler.toml`. Verify existing bindings and Facebook cron/queue/DLQ settings. The site must retain dashboard-managed routing, no configured routes and no public preview.
4. Owner explicitly stages only reviewed automation files and permanent regression tests, including the new `dec7-regression.test.js`; do not use a blanket add that includes unrelated local security notes/evidence. Commit on top of `8e55337`, verify the staged diff, then push with release authorization. The push automatically deploys **only the site**.
5. Wait for successful site CI and verify the new site at 100%, unavailable/partially available rendering, current staff meals, and `/_image` returning 404 with `no-store`. Then owner deploys the Facebook Worker separately from that same reviewed revision: `npx wrangler deploy -c workers/fb-feed/wrangler.toml`. Site-first ordering puts the corrected display in place before changed automation begins normal writes.
6. Verify both deployment versions, then observe the next natural scheduled/webhook run with read-only checks: unchanged-source staff corrections preserved, no duplicate meals or sends, no unexpected re-extraction of the failed import. Observe genuine fresh evidence when available; do not create a production retry or notification test. Confirm new unpriced verified rows display without a price.
7. If rollback is needed, independently roll back the affected Worker using `npx wrangler rollback 8664f64b-2cfd-4f79-86b9-04e23bf80379 -c wrangler.toml` for the site or `npx wrangler rollback 2a907ad3-d223-4d48-aa35-f6ffd4993ad9 -c workers/fb-feed/wrangler.toml` for Facebook. Reverify traffic and security. Do not roll the site back to pre-security `c9700540` or revert security commits. A code rollback does not reverse automatic D1 writes or sent mail; inspect resulting state and preserve staff corrections rather than restoring an older database.
8. After authorized integration and verification, obtain owner approval to retire the older `dec7-automation-fixes` worktree and branch. It remains preserved at base `82267de`; no cleanup was performed by this review.

## Verification and evidence

Reused Claude's saved logs: Facebook **1,967/1,967**, website **520/520**, Astro zero errors/warnings, build passed. No full suite was repeated.

Additional checks:

- **37/37 selected existing regressions passed**: `.wrangler/dec7-automation/review-targeted.log`.
- **Seven independent probes: three passed, four failed**, establishing the three findings (two delivery failures): `review-probes.log`, `review-ambiguous-delivery.log` and `review-source-ordering.log` in the same directory. The additional source-ordering probe confirms an unchanged rejected source stays inert, a newer verified revision of that same post replaces older staff corrections, and repeat scans do not duplicate writes. The four expected-behavior failures are evidence of candidate defects, not environment failures.
- Reproducible local probe copies: `review-nov2-weekly-lunch.test.js`, `review-delivery.test.js`. They import the application modules and use local SQLite/mocked Facebook/AI/mail only. Run with `node --test --test-name-pattern="independent review:" .wrangler/dec7-automation/review-nov2-weekly-lunch.test.js .wrangler/dec7-automation/review-delivery.test.js`.
- Production version evidence: `review-site-deployments.log`, `review-fb-deployments.log`; original import/event SELECT evidence: `review-original-rejection.json`. Preserve these ignored local files for the implementing agent.
- Candidate tracked diff and hashes: `review-candidate.patch`, `review-SHA256SUMS.txt` (also hashes the untracked permanent December 7 regression file and original query evidence).

Worktree completion check: primary checkout and all pre-existing worktrees were preserved; this review created no branch, stash or worktree. Staged/unstaged and ignored review evidence were checked. Integration and cleanup are explicitly deferred because this is a NO-GO review and commit/push/deploy/cleanup authorization was not given. The older automation worktree contains unique recovery material and must remain until owner-authorized integration and cleanup.
