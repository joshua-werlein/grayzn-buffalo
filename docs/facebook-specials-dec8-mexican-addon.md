# December 8 Mexican Night add-on price remediation

Status: **minimal-scope revision after Sol's final review (NO-GO on the re-association merge); locally verified; awaiting independent re-review.** Not committed, pushed or deployed. No production D1, KV, R2, secret or configuration change was made. No import was replayed and no notification was sent. The owner reserves commit, push, deployment, replay and notification.

## Checkpoint

- **Task and owner:** December 8 Mexican Night incident. Claude Code (Opus 5.5), Execution Mode, 2026-12-08. Scope: strict minimal change at the owner's direction.
- **Base:** primary checkout, `main` = `8e55337`, uncommitted, on top of the December 7 candidate Sol approved (`fix-candidate.patch`, `f5dfb232…`). Production Worker `2a907ad3` was built from `9c85686`. No Worker file changed between `9c85686` and `8e55337`, so `HEAD` is exactly the production Worker source.
- **Production evidence (read-only, run by the owner):** `.wrangler/dec8-mexican/` contains `q1`–`q5` JSON files, the poster `poster-0dd98732….img` and `evidence-SHA256SUMS.txt`. Sol independently verified them: the poster's SHA-256 prefix equals the import's `image_hash` `865c2f5267fb0de5`, and both fixture readings equal production events 1190 and 1193.
- **Previous candidate (superseded):** the re-association merge is preserved for reference only, at `.wrangler/dec8-mexican/mexican-menu.reattach-candidate.js` and `combined-candidate.patch` (`32a495b4…`).

## What the poster prints (verified against the R2 image)

Every dish and price published correctly: 2 Soft Shell $7.75, Enchilada $9.25, Burrito $10.25, Nacho Deluxe $9.75, Chimichanga $12.25, Taco Salad Large $9.00 / Small $8.50 / Mini $6.00, and Chips & Salsa or Chips & Cheese $4.00. So did the general banner: Substitute chicken $1.50, Add Nacho Cheese $1.50, Substitute Queso 50c → $0.50, and Substitute Shredded Cheese for Nacho Cheese 50c → $0.50. The only defect is the line printed **under Chips**, `Add nacho cheese or salsa +$1.50`, which was published without its price.

## Root cause (unchanged; confirmed by Sol)

1. Attempt 0 put the add-on under Chips, but gave title-only evidence for every dish. It was correctly rejected (`… facts differ … "2 Soft Shell ... $7.75"`).
2. The Mexican repair prompt said *"keep only ingredients in the description"*, and the base prompts sent every `Add …` line to the general group. Attempt 1 completed the evidence for every other dish but **deleted** the Chips add-on and its price. That reading was internally consistent, so it validated.
3. The publisher kept the recurring, price-free template line, and the unconfirmed-entry alert sent once. This is the established behavior, and no price was invented.
4. There was no code-level conflict with the general `Add Nacho Cheese $1.50`: the identities are distinct.

## Minimal-scope correction

| File | Change relative to production |
|---|---|
| `workers/fb-feed/extraction.js` | **Prompt text only.** (a) `ITEM_ADD_ON_RULE`, in the dedicated Mexican prompt and the combined prompt: an add-on printed inside one item's block goes into that item's description and evidence with its printed price. It is not moved to the general group, omitted, or combined with a similar general entry. Only general add-ons go in "Substitutions & Add-ons". (b) Descriptions may include the item's own add-on lines. (c) The shared repair sentence now reads "keep only ingredients and that item's own add-on lines in the description". (d) `MEXICAN_EVIDENCE_REPAIR`, Mexican repair only: fix a mismatch by completing the evidence; never delete printed text or prices. |
| `workers/fb-feed/mexican-menu.js` | **Restored to production** (byte-identical to `HEAD`). The re-association mechanism is removed. |
| `workers/fb-feed/guarded-auto.js` | **The `{reattach:true}` argument is removed.** The file is byte-identical to the approved December 7 candidate. |

Validation, publication, the merge, scheduling, notification handling, staff overrides, source precedence, the import identity and the parser version (19) are all unchanged. No completed import is reprocessed.

### Sol's two blockers: resolved by the production safeguards alone

- **Current general placement:** the existing merge keeps a priced add-on where the poster printed it, and its existing rule drops the stored dish line ("an accessory printed separately must not also survive under its dish"). No history moves or prices anything, and no alert is sent.
- **Conflicting or identical duplicate identities:** the existing merge throws `Duplicate Mexican Night item` in either order. Publication is held with the menu unchanged, and exactly one `mexican_night_failed` review alert is sent.

Sol's probes (`final-review-pipeline.test.js`, `final independent review:`) pass 2/2 on this tree (`minimal-sol-blockers.log`). The pure diagnostic throws in all three orders (`minimal-duplicate-diagnostic.log`). The existing safeguards were sufficient, so no scope expansion was needed.

### Observation (no change; existing production behavior)

If a future poster prints a dish **without** an add-on line that the recurring template lists, the template's text, not its price, stays under the dish and the unconfirmed-entry alert names it. This is how production behaved today. Templates are price-free by contract, so no historical price can override a poster. Changing this would be a publication redesign and is out of scope.

## Tests (December 8)

- `workers/fb-feed/dec8-mexican-addon.test.js` (8): existing merge behavior (poster placement and text win; the similar general entry stays distinct), duplicates throw in every order, the prompt rule in all three prompt paths with no poster-specific text, add-on price validation (missing from evidence, different amount, uncertain), and both actual production readings including the repair request built for the real rejection reason.
- `workers/fb-feed/alert-runtime.test.js` (10 new, December 8 harness with the actual readings): production reproduced (publish, unpriced recurring line, one `mexican_night_incomplete` email); repair wording; a corrected reread publishes `+$1.50` under Chips with every other price and no email; an uncertain add-on price holds the menu and alerts; general placement publishes as general (Sol P2); conflicting and identical duplicates hold and alert once (Sol P1, three cases); a newer poster's new price (`+$2.00`) replaces an earlier staff-priced `$1.50`.
- The November 10 *complete poster* expectation is **restored to production**. No existing expectation is changed by December 8.
- Fixture: `tests/fixtures/dec8-mexican-night.json` (both production readings).

## Production follow-up (owner decision; not done)

Optional staff save in *This Week's Mexican Night*: `Chips & Salsa or Chips & Cheese - $4.00` / `Add Nacho Cheese or Salsa +$1.50`. Do not replay or reset import `0dd98732…`, and do not bump the parser.
