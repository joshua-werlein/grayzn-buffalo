# Final independent review: December 7 and December 8 automation

## Revision 2: targeted independent GO (December 8, 2026)

**The exact minimal revision 2 candidate receives GO.** This supersedes the revision 1 NO-GO below. The owner has conditionally authorized its commit, push and site-first/Facebook-second release, provided every remaining release gate passes. No implementation changes were introduced by this re-review.

- All 15 entries in `minimal-review-SHA256SUMS.txt` verify. The combined tracked patch is byte-identical to `minimal-combined-candidate.patch`, SHA-256 `9a1fc752dfb4d88fa1698177a02f453f342847d6138b5f8eaafcad832267cf02`.
- All 15 tracked files reconstruct exactly from the approved December 7 patch plus `minimal-dec8-incremental.patch`. `mexican-menu.js` is byte-identical to HEAD and production source `9c85686`; `guarded-auto.js` matches the approved December 7 candidate. No reassociation mechanism remains. The only December 8 production-code changes are extraction and retry instructions in `extraction.js`.
- Both original independent blocker probes now pass: current general placement remains general; conflicting duplicate identities hold publication and send one mocked review alert. The 18 selected December 8 regressions also pass, covering both conflicting-price orders, identical duplicates, correct dish-specific prices, uncertainty, omission alerts/deduplication and a newer printed price. Independent total: **20/20 passed**.
- Reused checksum-verified final evidence: Worker **1,995/1,995**, application **520/520**, targeted **365/365**, Astro **0 errors / 0 warnings**, successful build. No full suite or general security audit was repeated.
- The approved December 7 changes and deployed security files, dependencies, configurations and workflow remain unchanged. Parser version stays 19; no historical import replay, incident reset, test notification, data restore or worktree removal is included.
- Before commit, fresh production deployment lists confirmed site `8664f64b-2cfd-4f79-86b9-04e23bf80379` and Facebook `2a907ad3-d223-4d48-aa35-f6ffd4993ad9` at 100%; both Worker dry runs passed. Bounded SELECT-only production snapshots captured the staff/import/incident baseline. Origin main still equals base `8e55337`.
- Release must stop if staged-content verification, push/CI, production site/security acceptance, Facebook deployment or final preservation checks fail. Local release logs and final evidence are under `.wrangler/dec8-mexican/release-*`; the shared deferred-task tracker records the actual outcome. The historical revision 1 report below remains preserved as evidence.

## Revision 1: superseded review

**Combined release: NO-GO. December 7 corrections: GO for code review. December 8: NO-GO.** Two new release blockers remain in the add-on association logic. All three findings from the previous December 7 review are resolved.

Reviewed December 8, 2026 (America/Chicago), in Execution Mode by Codex, independently of Claude Code. Implementation ownership remains with Claude Code. Base: primary checkout, `main`, `8e55337561eb51aa771d343d43d720a51c5b0625`. No application code was changed. This review added this report and ignored local probes/logs only. No commit, push, deployment, replay, production read/write, incident reset or real notification was performed. Production conclusions below use the preserved production evidence, not a fresh live-state assertion.

## Candidate and evidence fingerprints

- Current `git diff HEAD` is byte-identical to Claude's `combined-candidate.patch`: SHA-256 `32a495b4f1ccc436ed128e354624f1846ee4bceb4c593b088a65c67033207e1d`.
- All 26 manifest entries verify: December 7 `fix-SHA256SUMS.txt` (6), December 8 `review-SHA256SUMS.txt` (14), and `evidence-SHA256SUMS.txt` (6). These include the permanent new tests, fixture, prior patches and completed test logs.
- Both December 8 fixture attempts equal the actual `raw` responses in production events 1190 and 1193. Attempt 1 also equals the import's persisted `extracted_json`.
- Poster SHA-256 is `865c2f5267fb0de58766d7d47937f480489be4218ee33e00ec23aee5a1b0a4d5`; its prefix matches import `0dd987321b5874b0ccd93dd3020c957a` / post `583672228384067_1796672058667337` / `image_hash=865c2f5267fb0de5`. The downloaded object key matches that import. The viewed JPEG is byte-identical to the preserved object.
- The old `review-SHA256SUMS.txt` under December 7 describes the pre-correction candidate; its regression-test hash is historical, not the final fingerprint. The final manifests above are the release-candidate authority.

## December 7: confirmed root causes and recheck

The saved original import `9058af6bb97d67c3579c6ab8189b173e` confirms two consecutive extraction failures: attempt 0 appended a drink to every meal without capturing the supporting footer; attempt 1 retained that mismatch and added `Price not listed for individual meal`. The old uncertainty vocabulary rejected the latter. Separately, a rejected weekly meal source vetoed the daily poster's delivery, the withheld result did not alert, and unavailable services still displayed offers.

All previous blockers are resolved:

1. **P1 delivery fail-open:** neutralizing a meal rejection now requires positive structural and fixed-reason evidence, complete row accounting, and absence of unexplained uncertainty. Empty entries, blurry delivery text, unknown notes/reasons, qualified availability, cancellation, malformed/hybrid sources, unfinished imports and staff exclusions remain vetoes. The withheld alert retains mocked at-most-once dispatch and manual-unavailable suppression.
2. **P2 unpriced meals:** the exact production absence-only note is accepted only for unpriced content/evidence. Verified rows publish without a fabricated price. Mixed, unreadable and contradictory price evidence still holds. The drink normalization still requires the reading's own footer evidence.
3. **P2 ordering:** partial-row and whole-poster suppression use `verifiedPostTimes`. Genuine newer caption/image versions alert; comment-only timestamps do not acquire precedence. Unknown ordering cannot prove that staff corrected the newer evidence. Unchanged sources preserve later staff corrections; newer verified sources can replace them.

The historical probe remains 6/7 because its seventh assertion demands the old final reason `Missing or uncertain weekly meal evidence`. The corrected validator still rejects all five historical rows, now for `Weekly meal facts differ from original evidence`: the drink remains unproven without footer evidence. The permanent production-reading test verifies that result, and separate faithful/unpriced publication tests pass. This is an obsolete assertion, not a regression; preserve the original historical evidence rather than weakening validation.

Rendering checks pass: retain partially available offers before closing, hide entirely unavailable offers, show one closure notice, and avoid duplicating a staff closure. Kitchen restrictions do not qualify bar service.

## December 8: confirmed production root cause

The actual poster prints `Add nacho cheese or salsa +$1.50` directly beneath Chips, separate from the general banner's `Add Nacho Cheese $1.50`. Visual inspection confirms the other dish prices, Taco Salad size prices and general substitution prices.

Attempt 0 includes the Chips add-on in its description but supplies title-only evidence for every dish; the first fact mismatch correctly rejects the reading. The repair prompt restricted descriptions to ingredients, while the base prompt routed every add-on to the general group. Attempt 1 repairs other evidence but deletes the dish add-on and its price. It then passes its internally consistent fact checks. Publication keeps the recurring price-free add-on line, and the incomplete-menu alert sends once. The two cheese add-ons have distinct code identities; there was no code matching collision in that incident. The prompt is a supported causal explanation from the actual before/after responses and instructions, not a claim to know the model's internal reasoning.

The new prompts and corrected-reading pipeline preserve the dish-specific price and keep the similar general entry separate. Wrong amounts, prices absent from item evidence and explicitly unreadable prices remain held. However, the new merge creates the following failures.

## Findings by severity

### P1 — association rewrites bypass duplicate/conflicting-price protection

Location: `workers/fb-feed/mexican-menu.js:47` and `:69`; called by `guarded-auto.js:804`.

`reattachDishAddOns` selects the first matching add-on and removes it from the incoming items **before** `mergeMexicanMenu` checks duplicate identities. Supply two general entries with the same words and complete individual evidence, priced `$1.50` and `$2.50`. Both pass item-fact validation. One is moved into Chips' description; the other remains general, so the later duplicate check sees only one add-on identity.

Independent full mocked-pipeline reproduction publishes both amounts, records validation `ok`, and sends no alert after the grace period. A pure merge comparison confirms that the existing merge without reassociation throws `Duplicate Mexican Night item`. With reassociation it succeeds; reversing input order reverses which price is attached to Chips. This is a new regression in the fail-closed price/identity safeguard.

Required correction: validate duplicate/ambiguous incoming identities globally before any relocation can hide them. Conflicting prices must hold publication and trigger review. Retain a check after transformation as well, and add both input orders plus identical duplicate entries to permanent regressions.

### P2 — historical association overrides a newer poster's general placement

Location: `workers/fb-feed/mexican-menu.js:31` and `:43`; called by `guarded-auto.js:804`.

The current reading explicitly places a priced add-on in `Substitutions & Add-ons`, and Chips has no description. The stored menu alone supplies its dish association. If a newer poster intentionally moves the line into its general banner, the candidate silently moves it back under Chips and removes the general entry. The price exists in the reading, but its scope is inferred from history. No current item evidence proves that association; the candidate has already discarded per-item evidence when this merge runs. The independent mocked-pipeline probe confirms silent publication and no alert.

This violates the canonical-source rule that previous website values cannot become Facebook evidence. The same reading shape can mean either a model association mistake or a genuine changed poster; template uniqueness cannot distinguish them.

Required correction: preserve verified current grouping, or require current poster evidence establishing the association and hold unresolved association for review. Historical template membership by itself is insufficient. Removing the automatic reassociation while retaining the corrected prompts is a possible narrower implementation, subject to tests and re-review.

## Combined interaction and security checks

No additional cross-day blocker found. The Mexican-only evidence-repair sentence does not weaken weekly footer validation; the shared description sentence does not change weekly row processing. December 7 regression tests pass against the combined candidate.

Notification fingerprinting, evidence fences, grace periods, dispatch claiming, manual corrections, source-version logic and transactional publication guards remain in place. Parser version remains 19, and normal import claiming does not retry these finished historical imports. Deployment will not re-extract either December 7 or December 8 import. A failed/rejected source still cannot replace staff meals.

Security commits `c54675a` and `8e55337` remain in HEAD ancestry. Middleware, admin pages, dependency manifests/lockfile, Worker configurations, migrations, security tests and deploy workflow have no candidate diff. The refused image endpoint, no-store responses, origin checks and bounded food-photo picker pass selected independent tests. The complete application security regression evidence is reused from the fingerprinted 520-test run. No schema, binding, route, queue, cron or secret change is bundled. Existing deployment/WAF protections were not modified or independently re-audited live.

## Independent test results

All pipeline tests use local SQLite and injected Facebook/AI/mail mocks.

| Check | Result | Evidence under `.wrangler/dec8-mexican/` |
| --- | --- | --- |
| Weekly lunch, delivery, December 7 regressions, December 8 add-on tests | **122/122 pass** | `final-review-targeted.log` |
| Six existing December 8 pipeline cases plus two independent probes | **6 pass / 2 blocker reproductions fail** | `final-review-pipeline.log`, `final-review-pipeline.test.js` |
| Repeat only the two blocker probes, including post-grace dispatch | **Both fail; no mock sends** | `final-review-blockers.log` |
| Historical independent December 7 probes | **6 pass / 1 obsolete reason assertion** | `final-review-historical-probes.log` |
| Selected closure rendering, image denial, no-store and origin checks | **6/6 pass** | `final-review-render-security.log` |
| Bounded food-photo picker and retained association | **1/1 pass** | `final-review-picker.log` |
| Duplicate merge with reassociation off/on, both price orders | Old path holds; new path publishes either price first | `final-review-duplicate-diagnostic.mjs`, `.log` |

Reused Claude's checksum-verified final evidence: **1,992/1,992 Worker tests**, **520/520 application tests**, Astro **0 errors / 0 warnings / 29 hints**, successful build. The earlier syntax-error run is superseded. No full suite or build was unnecessarily repeated in this review.

Reproduce the new blockers from the repository root:

```powershell
node --test --test-name-pattern='final independent review:' .wrangler/dec8-mexican/final-review-pipeline.test.js
node .wrangler/dec8-mexican/final-review-duplicate-diagnostic.mjs
```

## Remaining owner actions and conditional release commands

**Do not deploy this candidate.** Claude Code should correct the two findings, add permanent regressions and refresh the candidate fingerprints/test evidence. Obtain independent re-review of that exact tree. A December 7-only release would require a separately reconstructed, fingerprinted and reviewed candidate; this verdict does not authorize selectively deploying the current mixed tree.

Staff may separately correct today's live Mexican menu through the normal admin editor: Chips `$4.00`, description `Add Nacho Cheese or Salsa +$1.50`. Preserve the corrected lunch week. Do not replay/reset imports `9058af6b…` or `0dd98732…`, bump the parser, clear incidents, send test mail or restore a database snapshot.

After correction, independent GO and owner release approval, run from the primary checkout:

```powershell
npm run build
npx wrangler deploy --dry-run -c dist/server/wrangler.json
npx wrangler deploy --dry-run -c workers/fb-feed/wrangler.toml
git diff --check
```

Confirm site dashboard-managed routing, no configured site routes/public preview, existing bindings, Facebook cron/queue/DLQ, and rollback-version availability. Explicitly stage only the reviewed files listed in the combined review package section 4, their necessary reviewed corrections, and this report. Exclude `.wrangler/`, `.dev.vars`, private security notes and unrelated work. Review the staged diff; owner then commits/pushes the approved tree:

```powershell
git diff --cached --check
git diff --cached --stat
git diff --cached
git commit -m "Correct weekly specials and Mexican Night add-on evidence"
git push origin main
```

Push triggers the **site-only** deployment workflow, which runs both suites, Astro and build against that commit. Wait for success; verify site 100% traffic, temporary availability rendering, preserved staff meals and `/_image` 404/no-store. Then deploy Facebook from that same revision, with no intervening edits:

```powershell
npx wrangler deploy -c workers/fb-feed/wrangler.toml
npx wrangler deployments list -c wrangler.toml
npx wrangler deployments list -c workers/fb-feed/wrangler.toml
```

Observe the next natural scheduled/webhook run using read-only checks. Confirm no historical re-extraction, overwritten later staff corrections, duplicate offers or duplicate sends. Fresh eligible evidence is the end-to-end opportunity; do not force an import for acceptance testing.

Recorded safe rollback targets are site `8664f64b-2cfd-4f79-86b9-04e23bf80379` and Facebook `2a907ad3-d223-4d48-aa35-f6ffd4993ad9`. Reconfirm them immediately before release. If the new automation is causing writes, stop its changed behavior first by rolling Facebook back, then roll back the site if needed:

```powershell
npx wrangler rollback 2a907ad3-d223-4d48-aa35-f6ffd4993ad9 -c workers/fb-feed/wrangler.toml
npx wrangler rollback 8664f64b-2cfd-4f79-86b9-04e23bf80379 -c wrangler.toml
```

Do not use pre-security site `c9700540`. Code rollback does not undo D1 writes or mail; inspect resulting state, correct through approved staff workflows, and preserve corrections. No migration or database restore is required.

## Worktree completion check and handoff

No branch, stash or worktree was created or removed. The primary checkout remains at `8e55337`, with no staged changes and the implementation candidate preserved. No tracked submodule entries exist. All five pre-existing worktree registrations remain. The December 7 worktree at `C:/Users/Jwerl/dev/.worktrees/grayzn-buffalo/dec7-automation-fixes`, branch `task/dec7-automation-fixes`, base `82267de`, still has nine modified files and must be preserved as recovery material. Other tasks' worktrees remain untouched.

Integration, deployment and cleanup are deferred because of this NO-GO verdict and the owner's explicit prohibition on those operations. After approved integration, verify canonical ancestry or patch equivalence and production dependencies before requesting owner-authorized retirement of that older task worktree/branch. Preserve ignored production evidence, local probes and rollback/recovery artifacts. The Codex review entry in the shared deferred-task tracker records this final review and remaining blockers.
