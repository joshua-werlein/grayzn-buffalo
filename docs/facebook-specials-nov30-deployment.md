# November 30 Facebook specials production deployment

Both releases were explicitly authorized by the owner, including the commit and push. The Facebook Worker deployed first, passed the production health gate, and only then was main pushed to start the matching site release. All dates below are November 30, 2026, Central Standard Time unless stated otherwise.

## Deployment versions and rollback points

| Service | Active version at 100% | Deployment time | Previous version retained for rollback |
| --- | --- | --- | --- |
| Facebook Worker `grayzn-fb-feed` | `33d84488-868b-445a-afb3-c08320c97feb` | 7:32:10 PM | `5a8e3bb6-a522-48e4-80cf-6bafbcaac383` |
| Site/admin Worker `grayzn-buffalo` | `684834eb-5c67-4dc7-9c01-7f55dc52e50b` | 7:45:27 PM | `bed2c529-4665-4b1b-93e1-473b0bf5b1b3` |

The implementation commit is `263c1d82db49ffa420da0fb92675e5ac0c9d9299`. The site release head is `14b474a886b83af41f38d751ddb2efc5f10524b1`; the additional commit normalizes line endings in the report and new test only, with no runtime change. The Facebook deployment message identifies implementation commit `263c1d82`. Both versions contain the same reviewed evidence and reconciliation helpers.

The [site release workflow](https://github.com/joshua-werlein/grayzn-buffalo/actions/runs/46554297666) completed successfully. Astro reported zero errors and warnings; the production build passed; all 515 application tests and all 1,932 Facebook Worker tests passed, with no failed, skipped or TODO tests. The names-only Worker secret preflight passed before deployment. The [implementation report](facebook-specials-nov30-fix.md) preserves the root causes, architectural changes and full regression coverage.

## Facebook Worker health gate

Before pushing the site release, read-only production checks confirmed the new Worker was live, the Facebook feed and public Specials endpoint returned 200, protected admin destinations redirected anonymous users to sign-in, and unsigned webhook verification returned 403.

Cloudflare settings comparisons preserved both Workers' binding definitions, secret binding names, non-secret variables, compatibility settings, observability settings and schedules. The Facebook cron remains `*/30 * * * *`; the site has no cron. The Worker deployment used `--keep-vars`. No Worker secret values were read or rotated, and no binding, schedule, queue configuration, WAF rule or runtime mode was intentionally changed.

## Manual correction and evidence verification

Production D1 SELECT snapshots before deployment, after the Facebook deployment, and after the site deployment matched all saved slots and their provenance. In particular:

| Monday destination | Preserved production value | Preserved manual edit time |
| --- | --- | --- |
| Lunch | Chicken Strips and French Fries and a Drink $9.75 | 10:06:22.222 AM |
| Nightly 1 | 2 Burgers and 1 Order of French Fries $14 | 4:31:51.348 PM |
| Nightly 2 | Half Rack Ribs with Mac N Cheese & Coleslaw $18.75 | 4:31:51.348 PM |

Both All Day values and their automation provenance remain unchanged. The original weekly, morning and evening extraction/candidate records, reconciliation evidence and publication settings were preserved.

The exact deployed reconciliation source was also evaluated against live production evidence through an adapter that permits SELECT only and refuses write operations. It returned `staff_correction_retained`, no rejected sources and `requiresWrite: false`. All Day 1 and 2 were `already_correct`; Lunch and both Nightly offers were intentionally retained newer staff corrections. This was a read-only planner evaluation, not a triggered production import or scan.

## Alert history and automatic-scan boundary

The morning incident `2026-11-30:daily:publication_blocked` retains its original send time, `dispatch_state=sent`, one attempt, original first-seen time and due time. No incidents were deleted, reset, requeued or sent as tests. The stored row still has `state=attention`; it has not been falsely reported as production-resolved.

The final eligible complete production scan was at 7:30 PM, before this deployment. Later normal cron invocations at 8:00 PM and 8:30 PM completed successfully on the new Worker, but correctly did not run food import/reconciliation after the 8 PM processing cutoff. No current-day or historical scan was forced merely to update the incident row. The read-only planner and permanent mocked alert regressions verify the corrected outcome; a new natural eligible scan/poster remains the live end-to-end publication/alert confirmation opportunity. November 30 evidence must not be backfilled on a later day.

## Post-site production verification

The final recorded configuration/slot/incident snapshot was taken at 8:38:45 PM. Both Workers were active at 100% on the versions above. Baseline comparison passed for both configurations, saved slot values and manual timestamps, original imports, incident send history, public security headers and admin authentication redirects.

Home, Menu, menu JSON, Contact, Specials and Facebook feed returned 200. Anonymous Admin Specials and Admin Automation returned 302 to `/admin`. `/vite.config.ts` and `/.env` were blocked with 403. Unsigned webhook verification returned 403. No staff save, login session creation, real alert dispatch or content mutation was used as a smoke test.

The live Facebook tail sample contained six invocations on `33d84488-868b-445a-afb3-c08320c97feb`, including the 8:00 PM and 8:30 PM cron invocations. All had outcome `ok`, zero exceptions and zero error-level logs. This is the observed sample, not an account-wide error-rate claim. The monitoring subscription was closed after verification.

## Remaining concerns and rollback procedure

- Historical webhook receipt remains unconfirmed because the earlier historic telemetry request returned 401. Stored extraction, reconciliation and publication evidence remains available and preserved.
- No new eligible poster was forced to prove automatic publication or create a live independent alert. The next normal eligible scan remains the production confirmation step; full historical replay and verified-dispatch safeguards passed locally and in CI.
- The unchanged morning row retains its historical attention/sent state, as described above. It is not evidence that the currently displayed meal or price is wrong. No incident reset is needed.
- Authenticated browser editing and real email delivery were not exercised as production tests; preserving data and avoiding test email were explicit release constraints.

No rollback was needed. If regression requires rollback, first review the exact live state and obtain authorization for any runtime-mode change. The old Facebook runtime does not understand the new independent incident fingerprints or per-slot authority map. The documented safe procedure pauses publication and alerts under explicit authorization before restoring the prior Facebook version; preserve all records and review outstanding proofs and slot ordering before resuming it. The prior site version is recorded separately above. Never restore the whole database, remove incident rows, reset sent timestamps or clear uncertain sends as a rollback shortcut.

## Evidence and repository handoff

Read-only snapshots, the SELECT-only planner result, deployment output, CI log and observed-invocation summary are retained under the ChatGPT project workspace `implementation/`: `production-baseline.json`, `production-worker-deployed.json`, `production-site-deployed.json`, `production-live-plan.json`, `comparison-site-deployed.json`, `facebook-deploy.log`, `site-deployment-ci.log` and `production-observed-invocations.json`.

The release is integrated into canonical main. No task worktree or temporary branch was created; existing unrelated worktrees and archived recovery material were left intact. This documentation-only closeout uses the repository's existing `[skip ci]` convention to avoid an unnecessary second deployment. No runtime or workflow configuration changes are included in that closeout.
