# Combined independent-review package: December 7 and December 8 automation corrections (revision 2, minimal scope)

For: Sol (High) or Astra, independent of the implementer. Implementer: Claude Code (Opus 5.5). Base: `main` = `origin/main` = `8e55337`, uncommitted in the primary checkout. Production at preparation: site `8664f64b`, Facebook Worker `2a907ad3` (built from `9c85686`; no Worker file has changed since, so `HEAD` is the production Worker source). Nothing has been committed, pushed, deployed, replayed or sent.

This revision responds to `docs/facebook-specials-dec7-dec8-final-independent-review.md` (December 7: GO for code review; December 8: NO-GO, findings P1 and P2), with the owner's instruction to apply a strict minimal change.

## 1. What to review

| Set | Patch | Status |
|---|---|---|
| **December 7** (approved) | `.wrangler/dec7-automation/fix-candidate.patch` (`f5dfb232…`). Unchanged. | Sol: GO for code review. |
| **December 8, revision 2** | `.wrangler/dec8-mexican/minimal-dec8-incremental.patch`: the exact change on top of `fix-candidate.patch`. Tracked: `extraction.js` (prompt text) and `alert-runtime.test.js`. New: `dec8-mexican-addon.test.js` and `tests/fixtures/dec8-mexican-night.json`. | Re-review |
| **Combined** | `.wrangler/dec8-mexican/minimal-combined-candidate.patch` (`git diff HEAD`) plus the untracked files in §5 | Release candidate |

Hashes: `.wrangler/dec8-mexican/minimal-review-SHA256SUMS.txt`. The superseded revision 1 (`combined-candidate.patch`, `32a495b4…`, and `mexican-menu.reattach-candidate.js`) is kept for reference only.

## 2. Response to the final review's December 8 findings

- **P1 (re-association bypassed the duplicate and conflicting-price protection)** and **P2 (history overrode a newer poster's general placement).** The re-association mechanism is **removed**. `workers/fb-feed/mexican-menu.js` is byte-identical to `HEAD` (production), and `workers/fb-feed/guarded-auto.js` is byte-identical to the approved December 7 candidate. No other association mechanism was added.
- **Both reproductions now pass on the production safeguards alone.** Sol's own probe file passes 2/2 (`minimal-sol-blockers.log`):
  - The general placement stays general, the stored dish line is dropped by the existing "accessory printed separately" rule, and no alert is sent.
  - Conflicting duplicates hold the menu unchanged and send exactly one `mexican_night_failed` alert.
  - The pure merge throws `Duplicate Mexican Night item` for `$1.50/$2.50`, `$2.50/$1.50` and identical entries (`minimal-duplicate-diagnostic.log`).
- **Kept:** the corrected Mexican extraction and repair prompts, so the model records a dish's own add-on with its printed price.
- **Permanent regressions added:** both of Sol's cases (with both orders plus identical duplicates), and a newer poster's new add-on price replacing an earlier staff-priced value.
- **Existing safeguards insufficient?** No. Nothing needed to be reported separately or expanded.

## 3. Behavioral changes relative to production (before → after)

Compared with `HEAD` (= production Worker source `9c85686`/`2a907ad3`, site `8664f64b`). Nothing outside this list changes behavior.

### December 7 (approved; unchanged in this revision)

| # | Area | Before (production) | After |
|---|---|---|---|
| 1 | Weekly extraction prompts | Footer notes could be appended to rows. An unpriced row could be marked uncertain. | Footers are copied into `poster_evidence`, never into rows. An unpriced row is not uncertain. |
| 2 | Weekly validation (`worker.js`, `evidence.js`) | `… & a Drink` appended to rows failed the fact check. `Price not listed for individual meal` held the row. | A trailing drink is removed only when the reading's own footer prints an all-specials drink note and the row's evidence lacks it. The closed absent-price wording is ignored only when the row has no price anywhere. |
| 3 | Delivery (`delivery.js`) | Any same-day non-staged source vetoed delivery. | A meal-only rejection of a weekly or Mexican source is neutral only with positive structural and fixed-reason evidence. Everything else still vetoes. |
| 4 | Delivery alert | Withheld delivery was treated as pending, so no email was sent. | `delivery_failed` "Delivery withheld" alert, at most once. An explicit cancellation stays silent. |
| 5 | Whole-poster weekly alert | Generic reason. | Fixed per-weekday reasons, never AI text. |
| 6 | Staff-correction alert suppression (`alert-runtime.js`) | A held weekday stayed in attention after staff entered lunch. | Suppressed when the staff edit is newer than the poster by `verifiedPostTimes`. An unknown order never suppresses. |
| 7 | Display (`SpecialGroup`, `DailySoup`, `specials.astro`, `temporary-hours.js`) | Unavailable services still listed their offers, and a staff `Closed` entry was duplicated by the notice. | A fully unavailable group hides its offers. No duplicate closed notice. Recurring cards show `Today: …` for affected services. Bar service is not qualified by a kitchen notice. |

### December 8 (revision 2)

| # | Area | Before (production) | After |
|---|---|---|---|
| 8 | Mexican base prompts (dedicated and combined) | Every `Add …`/`Substitute …` line goes to "Substitutions & Add-ons". A description is "ingredients or explanatory text". | General add-ons go there. An add-on printed inside one item's block stays in that item's description and evidence with its printed price, and is never omitted or combined with a similar general entry. A description may include the item's own add-on lines. |
| 9 | Shape-repair prompt (shared weekly and Mexican sentence) | "…keep only ingredients in the description." | "…keep only ingredients and that item's own add-on lines in the description." |
| 10 | Mexican shape-repair prompt only | No guidance on how to resolve a fact mismatch. | "Correct a difference … by copying the missing printed text into the evidence; never delete printed text or a printed price from the item." |

**Not changed:** the Mexican merge, validation (`sameMenuItemFacts`, the uncertainty gate, `validateMexicanNight`, the four-item cap), publication and its transactional guards, the unconfirmed-entry alert, notification fingerprints and dispatch, scheduling, staff overrides, source precedence, the import identity, parser version 19 (so no completed import is reprocessed), configuration, migrations, dependencies and security files.

## 4. Questions for the reviewer (December 8, revision 2)

1. Do items 8–10 only influence future AI readings? All deterministic Mexican code paths are production code.
2. Shared repair sentence (item 9): confirm the weekly repair is unaffected in practice. The December 7 weekly tests pass, and the "never delete" rule is Mexican-only.
3. Confirm that Sol's P1 and P2 probes pass and that no other association path exists (`grep reattach` returns nothing).

## 5. Files

Tracked, changed (15): `src/components/DailySoup.astro`, `src/components/SpecialGroup.astro`, `src/lib/temporary-hours.js`, `src/pages/specials.astro`, `tests/specials-rendering.test.mjs`, `workers/fb-feed/alert-detail.js`, `alert-runtime.js`, `delivery.js`, `delivery.test.js`, `evidence.js`, `guarded-auto.js`, `nov2-weekly-lunch.test.js`, `worker.js` (December 7); `workers/fb-feed/extraction.js` (December 7 and 8); `workers/fb-feed/alert-runtime.test.js` (December 8 tests). `workers/fb-feed/mexican-menu.js` is **no longer changed**.

Untracked, to include: `workers/fb-feed/dec7-regression.test.js`, `workers/fb-feed/dec8-mexican-addon.test.js`, `tests/fixtures/dec8-mexican-night.json`, `docs/facebook-specials-dec7-remediation.md`, `docs/facebook-specials-dec7-independent-review.md`, `docs/facebook-specials-dec7-dec8-final-independent-review.md`, `docs/facebook-specials-dec8-mexican-addon.md` and this file.

**Do not commit:** `docs/security-remediation-2026-12-06.md` (private; the repository is public) or anything under `.wrangler/`. Security-release files are unchanged: `src/middleware.ts`, `src/pages/admin/*`, `package.json`, `package-lock.json`, Worker configuration, migrations and the workflow.

## 6. Verification (revision 2 tree)

All runs use local SQLite with mocked Facebook, AI and mail. Logs are in `.wrangler/dec8-mexican/`.

| Check | Result | Log |
|---|---|---|
| Facebook Worker suite | **1,995/1,995**: 1,977 December 7 + 8 (`dec8-mexican-addon.test.js`) + 10 December 8 pipeline tests | `minimal-worker-full.log` |
| Application suite | **520/520** (includes the security regressions) | `minimal-app-full.log` |
| `astro check` / build | 0 errors, 0 warnings, 29 hints / complete | `minimal-astro-check.log`, `minimal-build.log` |
| Targeted (all Mexican Night, alert runtime, real-image, weekly lunch, delivery, December 7 regressions) | **365/365** | `minimal-targeted.log` |
| Sol's final-review blocker probes (P1, P2) | **2/2 pass** (previously 0/2) | `minimal-sol-blockers.log` |
| Duplicate diagnostic (production merge) | Throws in all three orders | `minimal-duplicate-diagnostic.log` |
| `mexican-menu.js` vs `HEAD`; `guarded-auto.js` vs December 7 candidate | Byte-identical | — |

The four verification points:
- **An accurate reading of the actual poster publishes correctly:** `+$1.50` under Chips, every other price, no email.
- **Incorrect or incomplete readings take the established path:** the production omission publishes without a price and sends one unconfirmed-entry email; uncertain, absent-from-evidence or different prices are held; duplicates are held and alerted.
- **Future posters can change placement and price:** general placement stays general, and a new `+$2.00` replaces an earlier staff-priced `$1.50`.
- **Existing behavior is intact:** full suites pass, and no existing expectation changed for December 8.

## 7. Release blockers and sequence (owner actions)

1. Independent re-review of revision 2 (December 8). December 7 is already GO for code review.
2. Follow the release sequence in the final review (dry runs, explicit staging of §5, commit, push to deploy the site, verify, then deploy `grayzn-fb-feed` from the same revision).
3. Do not replay or reset import `9058af6b…` or `0dd98732…`, bump the parser, clear incidents or send test mail. Keep staff corrections.
4. Optional now: a staff save adding `+$1.50` to *Add Nacho Cheese or Salsa* in This Week's Mexican Night.
5. Rollback targets: Facebook `2a907ad3`, site `8664f64b`. No migration or data change.
6. After integration, retire the `dec7-automation-fixes` worktree and branch with owner approval.
