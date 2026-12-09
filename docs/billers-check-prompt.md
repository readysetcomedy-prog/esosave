# Prompt for the website's AI: "ESO Save check" on the Billers page

Paste everything below the line to the AI that builds the Ruralmed website.

---

I need a new, read-only section on the **Billers page** that shows the **ESO Save check** for a run, plus the table it reads. Follow this repo's own rules (a migration file for every database change, applied the usual way; work on a feature branch, not `main`; list the files you changed when done).

## Background

ESO Save is our browser extension for the ESO EHR. When a crew finishes a report in it, its AI checks the run against what billers and Medicare look for, and ESO Save writes the result into this website's database, one row per run, keyed by run number. It contains **no patient name, date of birth or address**: only the run number and a list of checks with a short reason each. The billers need to open that list from the Billers page.

ESO Save writes the row itself with the anon key, exactly like this, so the table and its permissions must match:

```
POST /rest/v1/esosave_run_checks?on_conflict=run_number
Prefer: resolution=merge-duplicates,return=minimal
{ "run_number": "...", "call_log_entry_id": "... or null", "checks": [...], "fix_count": 2, "pass_count": 9,
  "checked_by": "LAST, FIRST", "checked_at": "2026-12-07T18:22:00.000Z", "version": "0.15.77",
  "sent_to_eso": true, "sent_at": "2026-12-07T18:25:00.000Z" }
```

`sent_to_eso` and `sent_at` are only in the body once the run has been sent to ESO; a later write for the same run number must update the same row (that is what `on_conflict=run_number` with `merge-duplicates` does, so `run_number` needs a unique constraint).

## 1. Database (migration)

Create `public.esosave_run_checks`:

| column | type | notes |
|---|---|---|
| `id` | uuid, primary key, default `gen_random_uuid()` | |
| `run_number` | text, not null, **unique** | matches `call_log_entries.runnumber` |
| `call_log_entry_id` | same type as `call_log_entries.id`, nullable | set by ESO Save when it found the run in the call log; no foreign key needed |
| `checks` | jsonb, not null, default `'[]'` | the list, see below |
| `fix_count` | integer, not null, default 0 | how many checks are "fix" |
| `pass_count` | integer, not null, default 0 | |
| `checked_by` | text | the crew member's ESO login name, "LAST, FIRST" |
| `checked_at` | timestamptz | |
| `sent_to_eso` | boolean, not null, default false | |
| `sent_at` | timestamptz | |
| `version` | text | ESO Save's version |
| `created_at` | timestamptz, default `now()` | |
| `updated_at` | timestamptz, default `now()` | keep current with a trigger on update |

Row level security on, with the same kind of policy our other anon-written tables use (for example `form_submissions`): the `anon` role may select, insert and update. Nobody deletes from the website UI.

`checks` is an array, already in display order, of objects:

```json
{ "key": "necessity", "label": "Medical necessity", "status": "fix", "reason": "No specific statement of why an ambulance was needed." }
```

- `status` is `"pass"`, `"fix"` or `"na"` (does not apply to this call).
- **Added 2026-12-08: the two scores.** `checks` may hold ONE entry with `"key": "scores"`
  (status `"na"`; it is not a line of the list and is not counted). Its `scores` object:
  `{"quality": {"score": 0-100, "says": "...", "raise": ["..."]}, "audit": {"score": 0-100 or
  null, "says": "...", "raise": ["..."], "limit": "documentation" | "call" | "none"},
  "overall": "..."}`. Show them at the TOP of the run's panel as two rings side by side,
  "Documentation quality" and "Audit readiness", the percentage in the middle (or "n/a" when
  `score` is null: no one was transported). Ring colour by score: 80 and over green
  (#16a34a), 65 to 79 yellow (#eab308), 50 to 64 light red (#f87171), under 50 dark red
  (#991b1b), grey for n/a. Under each ring its `says`; then "Would raise it:" with the
  `raise` items, or, when `raise` is empty, "As good as it is going to get for this call."
  (for audit with `limit` "call": "Held down by the call itself: documentation would not
  change it."). Under both, `overall` in bold, and in small grey: "Our own internal measure,
  to show whether a report needs more or is as good as it is going to get. It is not a
  prediction that any payer will or will not pay." In the list of runs, show the two
  percentages as small coloured chips beside the run's indicator. Rows written before this
  have no such entry: show nothing for them. No database change is needed.
- **Added 2026-12-08: worth sending back to the crew?** The same `scores` object may hold
  `"sendBack": {"answer": true | false, "why": "..."}` (it may be null or absent). Show it as
  one line between the rings and the `overall` sentence: "Worth sending back to the crew for
  corrections?" then a pill, **YES** in amber (#d97706, background #fffbeb, amber border) or
  **NO** in green (#16a34a, background #f0fdf4, green border), then `why`. When the answer is
  NO, and only then, show under it in small grey text: "Not worth sending back for the score.
  If any data in the report is incorrect, it still needs to go back to the crew to be
  corrected." In the list of runs, show a small amber "Send back" chip on a run whose
  `sendBack.answer` is true, and nothing otherwise. Ignore any `worthAudit` field in older
  rows: it is no longer used.
- **Added 2026-12-09: possible conflicts, apart from everything else.** `checks` may hold ONE
  entry with `"key": "conflicts"` (status `"na"`; not a line of the list, not counted). Its
  `conflicts` is a list of sentences, each a place where the AI thinks two things in the
  record do not agree. Show them in a box of their own UNDER the pass/fix list, amber border
  (#d97706) on pale amber (#fffbeb) when there are any, titled "Possible conflicts" with the
  count ("2 to look at"), then in small grey text: "Things the AI thinks do not agree. It can
  be wrong about these, so they are **not counted** in the scores or in what is to fix: look
  at each one before judging the report, and report the ones that are not real conflicts."
  then one line for each sentence. With an empty list, show the box in grey with "none
  found". In the list of runs, show a small amber chip with the count ("2 conflicts?") when
  there are any. Rows written from this version on have no `"key": "consistency"` line any
  more; for older rows that have one, keep showing it as before. No database change is
  needed.
- **Added 2026-12-09: the Physician Certification (done on the site: `EsoSaveCheck.tsx`).**
  When a PCS (HFS 2270) was attached and read, the list has one entry with `"key": "pcs"`,
  `"label": "Physician Certification (PCS)"`, `"status": "na"` and
  `"pcs": { "ok": true|false, "issues": ["Per HFS 2270 rules, ..."], "checkedAt": "<ISO time>" }`.
  It is not a check of the report: leave it out of the pass/fix lists and the counts. Show it
  as a box of its own after Passed: red with the issues, one per line, when there are any
  ("N to change"); green with "nothing to change" when there are none. In the list of runs,
  a small red chip "PCS ! N" when there are issues. A run with no such entry had no PCS read.
  No database change is needed.
- **Added 2026-12-08: acknowledged cards.** An entry may also carry `"ack": true` (its `key`
  is `ack1`, `ack2`…, its `label` "Acknowledged by the crew", its `status` `"na"`). It is a
  question the AI raised that the crew closed with the Acknowledge button; `reason` holds what
  the AI raised and what the crew wrote (or that they wrote nothing). Show these in their own
  group, in amber, under the heading "Acknowledged by the crew", after the pass/fix list, and
  show their count beside the run's indicator when there are any. They are not counted in
  `fix_count` or `pass_count`. No database change is needed: `checks` is already jsonb.
- `label` and `reason` are plain text written for people: show them as they are.
- The keys, in order: `callLog` (run number in the call log), `eso` (ESO's own validation), `paperwork`, `narrative`, `complaint`, `history`, `assessment`, `treatment`, `transport`, `necessity`, `signatures`, `transfer`, `consistency`. New keys may be added later: render whatever is in the array, do not hard-code this list.

## 2. Billers page

- For each run in the billers' table, match `esosave_run_checks.run_number` to the row's run number. Load the checks for all the runs on screen in **one** query (an `in` filter on `run_number`), not one query per row, and refresh them when the table's own data refreshes.
- Add a small indicator on each row that has a check (a narrow column or a badge beside the run number, whichever fits the page best without making rows taller):
  - green **ESO Save ✓** when `fix_count` is 0,
  - red **ESO Save ! N** (N = `fix_count`) when there is anything to fix,
  - nothing when the run has no row.
  - If `sent_to_eso` is false, show it muted with the hint "checked, not sent to ESO yet".
- Clicking the indicator opens a panel (a modal or side drawer in the page's existing style) titled **ESO Save check: run {run_number}**:
  - one line under the title: checked by `checked_by` on `checked_at` (local time), "sent to ESO {sent_at}" or "not sent to ESO yet", and "ESO Save v{version}" small and muted;
  - **To fix (N)** first, each as a red "!" with the label in bold and the reason;
  - then **Passed (N)**, each as a green "✓" with label and reason;
  - then **Does not apply (N)**, grey, collapsed by default;
  - a Close button. Nothing here is editable.
- It must work on the phone layout of the Billers page too.
- Do not change how the Billers page marks, colors or clears runs, and do not change anything ESO Save writes.

## 3. When done

Tell me the migration file name, the files changed, and how the indicator looks for a run with nothing to fix, a run with something to fix, and a run with no check.
