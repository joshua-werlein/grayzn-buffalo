# December 7 Facebook automation remediation

Status: **independent-review NO-GO corrections implemented and locally verified; awaiting independent recheck.** Not committed, pushed or deployed. No production D1, KV, R2, secret or configuration change was made, no rejected import was replayed and no notification was sent. Owner review is required before any commit, push, deployment, production replay or notification.

> **2026-12-08:** This candidate is unchanged and now forms part of a combined review with the December 8 Mexican Night fix. See `docs/facebook-specials-dec7-dec8-review-package.md` and `docs/facebook-specials-dec8-mexican-addon.md`.

## Checkpoint

- **Task and owner:** December 7 automation remediation. Claude Code (Opus 5.5), Execution Mode, resumed on 2026-12-07 at the owner's request.
- **Base:** primary checkout, `main` = `origin/main` = `8e55337` (security release, live site version `8664f64b`). Changes are uncommitted in the primary checkout.
- **Earlier work in progress:** the uncommitted diff in `C:\Users\Jwerl\dev\.worktrees\grayzn-buffalo\dec7-automation-fixes` (branch `task/dec7-automation-fixes`, base `82267de`) was copied onto `8e55337` without changing it. It is preserved as a patch at `.wrangler/dec7-automation/worktree-wip-82267de.patch` (SHA-256 `674d8758…`). The worktree and branch remain unchanged. Remove them only after this work is integrated and the owner approves.
- **Evidence:** `C:\Users\Jwerl\dev\.archives\development-audits\grayzn-facebook-2026-12-07\evidence` (posters, feed, public HTML at 5:30 PM CT, `SHA256SUMS.txt` verified). Test logs are in `.wrangler/dec7-automation/`.

## Confirmed facts (preserved evidence)

- **6:43 AM weekly poster** (`…_1794819922185884`): five unpriced weekday rows, with the footer notes `ALL SPECIALS COME WITH A DRINK.` and `DELIVERY AVAILABLE 11-1:30.` The 7:00 AM staff alert reported Monday–Friday held as *"Weekly poster failed validation; no weekday meal was verified"*. This was a whole-poster rejection after both readings, and nothing was published for Tuesday–Friday.
- **6:44 AM Monday poster** (`…_1794820458852497`): three priced offers, and `DELIVERY AVAILABLE 11-1:30`. Monday lunch and All Day published.
- **Delivery** was hidden all day, and **no delivery alert was sent**. The weekly alert was the only email.
- **Closure reposts:** the December 6 (`…_1793994688935074`) and December 7 (`…_1794981982169678`) posts are byte-identical (SHA-256 `9d301d05…`) reposts of the December 3 kitchen notice. Production showed one `Kitchen closes at 4 PM` banner.
- At 5:30 PM, **All Day** showed *Unavailable due to temporary hours* but still listed its offers. **Nightly** showed both the notice and a `Closed` entry. The recurring "On the Regular" cards showed no qualification.

## Root causes

1. **Weekly rejection (confirmed by Sol's read-only evidence, `.wrangler/dec7-automation/review-original-rejection.json`).** Both failure modes occurred in sequence. Attempt 0 appended `& a Drink` to every row without recording either footer (`Weekly meal facts differ`). Attempt 1 kept that mismatch and added `Price not listed for individual meal` to every row; the stored reason was `Missing or uncertain weekly meal evidence` ×5.
2. **Delivery suppressed (confirmed in code).** `reconcileDelivery` treated any same-day source that was not `staged`/`ok` as a veto (`delivery.js`, eligibility gate). The weekly poster's meal rejection therefore withheld delivery that the Monday poster had verified. The alert policy mapped `withheld` to `pending`, so staff were never told.
3. **Evening offers listed while unavailable (confirmed in code).** `SpecialGroup` added the availability label but still rendered the offers. A staff `Closed` entry was shown together with the notice. Recurring cards had no same-day qualification.
4. **Duplicate closure announcements:** **no conflicting records found.** Identical images share one cached reading (keyed by image hash). Hours parsing is deterministic. Equivalent notices coexist by design, and the presentation selects one per date and scope. The new pipeline test locks this behaviour in. A guard that held repost readings which disagree was prototyped and then withdrawn: with deterministic parsing it could only fire when a new caption changes the schedule, and that is legitimate newer Facebook evidence under the source-of-truth policy.
5. **Staff corrections kept alerting (found while testing).** A weekday held by validation, or a fully rejected weekly poster, stayed in `attention` after staff entered the lunch. The rejected poster's alert snapshot also never loaded Tuesday–Friday, so the correction could not be proven.

## Changes

| Area | Change |
|---|---|
| Extraction (`extraction.js`) | The weekly prompts restrict each row to its own weekday row. Footer and poster-wide notes (drink, delivery) belong in `poster_evidence`. An unpriced row is not an uncertainty. |
| Validation (`worker.js`, `evidence.js`) | A trailing `and a Drink` is removed from a row's content only when the reading's own `poster_evidence` prints an all-specials drink note and the row's evidence has no drink. The row must then match its printed evidence exactly. An uncertainty consisting only of a closed-vocabulary "no price printed" note is ignored only when the row has no price anywhere. Every other note, or any price, still holds the row. |
| Row reasons in alerts (`alert-runtime.js`, `alert-detail.js`) | A whole-poster rejection now lists fixed per-weekday reasons (row differs from print / uncertain / price), never AI text. |
| Delivery (`delivery.js`) | A finished, image-backed weekly or Mexican Night reading that staff have not excluded and that food validation rejected is neutral for delivery (`meal_rejected`). It still blocks if its reading or caption has a delivery field, a cancellation, or uncertain or restricted delivery wording. A daily-shaped rejection, an unparseable or unfinished source, and staff exclusion still block (fail closed). |
| Delivery alert (`alert-runtime.js`, `alert-detail.js`) | When delivery is withheld while a current poster printed it, staff now get a `delivery_failed` alert with a *"Delivery withheld"* explanation. An explicit cancellation stays silent, as an intentional outcome. |
| Display (`SpecialGroup.astro`, `DailySoup.astro`, `specials.astro`, `temporary-hours.js`) | A group that is entirely unavailable keeps its label and notice but hides its offers. A staff `Closed` entry is not duplicated by the notice. Recurring cards show `Today: …` only for today's affected services. Bar service is not qualified by a kitchen notice. |
| Staff corrections (`alert-runtime.js`, `guarded-auto.js`) | A held weekday whose lunch slot has a staff edit newer than the poster counts as suppressed, not an outage. For a rejected weekly reading, the alert snapshot also reads the one week containing today, and the preliminary read selects `extracted_json` so the snapshot fence matches. A newer verified poster still replaces the staff value. |

### Partial approval of weekly rows (evaluated, no change)

Verified rows already publish automatically, and only failing weekdays are held. Staff approval exists only for daily offers, so held weekly rows are corrected in the editor, and that correction now clears the alert. An "approve this held row" action would publish text that failed verification. It would also add a new authenticated admin write path that needs its own CSRF, authorization and independent security review. **Recommendation:** do not add it now. Revisit only if editor corrections prove too slow.

## Verification (local)

- Worker suite: **1,967/1,967** (the carried-over work alone ran 1,956/1,956). One existing October 19 protection test (`delivery.test.js`) asserted that a weekly poster rejected only for its meals withholds delivery, which is the behaviour this task changes. That case now expects delivery to publish. A rejected variant **with** delivery-cancellation wording was added to the protection matrix, and it still holds delivery.
- Application suite: **520/520**. This includes the security regressions: `/_image` is refused, the photo picker uses bounded keyset pages, and saved weeks are bounded.
- `astro check`: 0 errors, 0 warnings. `npm run build`: complete.
- New regressions: `workers/fb-feed/dec7-regression.test.js` (delivery gate fail-closed matrix, and three closure reposts → one notice, withdrawal and evening unavailability). There are 13 `December 7` tests in `nov2-weekly-lunch.test.js` (extraction, footer and price reconciliation, row reasons, delivery publish/withhold/alert, staff corrections) and 2 in `tests/specials-rendering.test.mjs`. The carried-over rendering tests had lost their regex backslashes and had never run; they are fixed.
- Security-release files (`src/middleware.ts`, `src/pages/admin/reviews.astro`, `src/pages/admin/specials.astro`, `package.json`, `package-lock.json`) are unchanged.

## Independent review corrections (December 7, evening)

Sol's review (`docs/facebook-specials-dec7-independent-review.md`) returned NO-GO with three blockers. All three are fixed; nothing else was changed.

| Finding | Fix |
|---|---|
| **P1 delivery fail-open** (`delivery.js`) | `mealOnlyRejection` now needs positive evidence. A rejection is neutral only when the source is finished, rejected, image-backed and not excluded, and the reading is a structurally complete weekly reading (1–5 unique weekday rows, each with content and evidence) or Mexican Night reading (non-empty groups and items) with no daily or delivery fields. The stored `validation_reason` must be the validator's own fixed format, with one recognized meal or price reason for every row (Mexican: only `item facts differ`). Rows may carry no AI uncertainty except a recognized absent-price note, and no row or item may mention delivery. Delivery wording in the heading, footer or caption must be a stand-alone plain availability statement (`DELIVERY AVAILABLE 11-1:30`). Anything else, including `entries: []`, `Delivery text is blurry`, an unexplained note, a qualified or questioned footer, an unknown reason or an unparsable reason, keeps the veto. A withheld result still raises the `delivery_failed` alert. |
| **P2 unpriced specials** (`evidence.js`, `extraction.js`) | The closed absent-price vocabulary now accepts the production wording `Price not listed for individual meal` (and `for this/each row/meal/item`). It is still ignored only when the row has no price anywhere. Mixed, questioned or priced notes still hold the row. The weekly prompts now require footer lines to be copied verbatim into `poster_evidence` after the heading, and the legacy example no longer appends `& a Drink` to rows. The footer safeguard is unchanged: the production reading, which has no footer evidence, stays held (`Weekly meal facts differ`). A prompt-conformant reading publishes all five rows without a price. |
| **P2 staff-correction ordering** (`alert-runtime.js`) | Staff suppression for held rows and for whole-poster rejections now compares the staff edit with `verifiedPostTimes` (the publisher's source-version order), not `fb_created_time`. An unknown order (`NaN`) never proves a correction. |

Unchanged: the publisher, the parser version (19), the failed import identity (no replay or retry), cancellation detection, notification deduplication and the security-release files.

### Verification (corrections)

- Targeted: `nov2-weekly-lunch`, `delivery`, `dec7-regression`: **113/113**.
- Sol's probes (`review-*.test.js`): 6/7 pass, recorded in `.wrangler/dec7-automation/fix-sol-probes.log`. The remaining probe asserts the candidate's old final reason. With the price fix, the same production reading is now held only by the footer-drink mismatch, which the permanent test asserts.
- Full suites: Worker **1,977/1,977** (1,967 plus 10 new), application **520/520**. The application suite was rerun because it imports the changed Worker modules. `astro check`: 0 errors, 0 warnings. `npm run build`: complete. Logs: `fix-worker.log`, `fix-app.log`, `fix-astro-check.log`, `fix-build.log`.
- New permanent regressions: the production readings (both attempts, embedded verbatim), the isolated price wording, unreadable, conflicting and mixed price notes, an unpriced pipeline publication, and caption-edit, image-edit and comment-only ordering in `nov2-weekly-lunch.test.js`. Sol's malformed and blurry pipeline reproductions plus an unexplained-note case and a qualified-footer case are in `delivery.test.js`. A 17-case positive-evidence matrix is in `dec7-regression.test.js`. The existing meal-only test now uses the validator's real rejection reason.

### Review package

`.wrangler/dec7-automation/fix-incremental.patch` is the exact change from Sol's reviewed candidate (base hashes verified, including the untracked `dec7-regression.test.js` at `57eef2dd…`). `fix-candidate.patch` is the full tracked diff against `8e55337`. Hashes are in `fix-SHA256SUMS.txt`.

## Release blockers and next steps

1. Independent targeted recheck of the three corrections (Sol High or Astra), using `fix-incremental.patch`.
2. The owner dry runs both Workers, then commits only the reviewed automation files and the permanent tests. Use no blanket add. Push, which deploys the site, and verify. Then deploy the Facebook Worker (`grayzn-fb-feed`, currently `2a907ad3`). Follow the sequence in the review document, section 8.
3. Do not replay import `9058af6b…`, reset it, bump the parser or clear incidents. Keep the owner's corrected week.
4. Rollback: redeploy `2a907ad3` or `8664f64b`. There is no migration or data change.
5. After integration, retire the `dec7-automation-fixes` worktree and branch with owner approval.
