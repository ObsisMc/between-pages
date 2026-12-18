# Google Docs nobody edited were set aside because their revision IDs changed format

## Executive summary

From 2026-12-05, almost every Google Doc the worker writes was renamed "（在 Google 改过，已停止更新）" at its next write and replaced by a new Doc, though nobody had touched it in Google. The worker decided "changed in Google" by comparing the Docs API `revisionId` it stored at its last write with the current one. Google documents that this ID is opaque, guaranteed for only 24 hours, and may change format; on 12-05 it began returning a second format. The bug escaped because the ADR, the code, the fake Google in the tests and the manual checklist all assumed the ID is a stable version counter, and nothing in the system modelled the documented exceptions. Durable lesson: read the contract of the field you compare, and make the fake at least as unstable as that contract allows.

## Summary

The readable copy ([server-backup-and-google-docs](../adr/2026-10-28-server-backup-and-google-docs.md) D8, invariant 8) promised never to overwrite an edit made in Google: a Doc changed there keeps its content under a new name and a new Doc carries on. The implementation (#43, merged 2026-10-29) stored the revision ID returned by each `batchUpdate` in `google_day_docs.revision_id` and, before the next write, judged the Doc changed when `documents.get` returned a different ID. The daily check did the same when Drive's modified time was later than the last write. The `Together` Docs ([google-copy-beyond-diaries](../adr/2026-11-17-google-copy-beyond-diaries.md), #99, 2026-11-18) reused the rule, including the recovery of a rename left unrecorded.

The [Docs API reference](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents) says a revision ID "is only guaranteed to be valid for 24 hours", that its format "might change over time", and that a changed ID may come from internal factors such as ID format changes. Only "unchanged ID → unchanged document" is promised. The app relied on the converse, hours or days later.

## Impact

- 77 `doc_replaced` entries on the two people's backup pages between 2026-12-05 17:22 and 2026-12-17 22:28 UTC; day Docs set aside per week: 9 of 29 (week of 11-30), 44 of 54 (12-07), 13 of 27 (12-14), plus 11 `Together` Docs.
- Dozens of "已停止更新" Docs in each Drive, several per day for days written in more than one sitting. They have to be removed by hand; the app never deletes Drive files.
- No diary text was lost or misattributed: each set-aside Doc kept its content, and each new Doc held the full day. Nobody's Google edit was overwritten.

## Timeline

- 2026-10-28: server-backup-and-google-docs adopted; D8 specifies `writeControl.requiredRevisionId` and "the revision the app last wrote". It cites the `batchUpdate` page, not the `revisionId` field.
- 2026-10-29: #43 merges the set-aside and the daily check. Manual checklist items 1–3 pass with a real Google account the same day; item 7 (edit in Google, then write) is deferred and never run.
- 2026-11-18: #99 extends the copy to `Together` Docs; the rename intent is accepted when "the revision differs" and name and text match.
- 2026-11-20 to 12-04: every stored ID starts `AHj4eM…`; no Doc is set aside.
- 2026-12-05: IDs starting `AIABs5…` appear among them; the first false set-aside is recorded at 17:22 UTC.
- 2026-12-18: Ray reports many "在 Google 改过" Docs he never edited. A first reading of Drive metadata blamed opening a Doc (its last revision matched `viewedByMeTime`); the production `written_at` column showed those were the app's own writes. The distribution of stored ID prefixes by date, and Drive's revision history (the last revision of each set-aside Doc is the app's write), pointed to the ID format. ADR [google-doc-change-by-modified-time](../adr/2026-12-18-google-doc-change-by-modified-time.md) (#168) and the fix follow.

## Root cause

The worker took "a different revision ID" for "someone edited the Doc". Google's ID is an opaque token with a short guarantee; a format change makes every stored ID differ from the current one without any edit.

```ts
// Broken: a stored ID, hours or days old, compared with today's.
const state = await docRevision(endpoints, token, current.docId);
if (current.revisionId && state.revisionId !== current.revisionId)
  throw new DocUnavailable('changed');
```

```ts
// Fixed: Drive's modified time against the time recorded after the app's own write or
// rename; the write requires the revision read just before, inside Google's guarantee.
const state = await docRevision(endpoints, token, current.docId);
const file = state && (await fileState(endpoints, token, current.docId));
if (!state || !file || file.trashed) throw new DocUnavailable('missing');
if (current.revisionId && changedSince(file.modifiedTime, current))
  throw new DocUnavailable('changed');
```

## Why every test missed it

- **Unit and API tests**: the fake Google (`apps/api/test/google.ts`) returned `rev-<n>`, incremented only by a write or an edit. It encoded the very assumption that broke, so every set-aside test passed for the right Docs and could not produce a wrong one.
- **Browser tests**: they do not run the worker or a Google stand-in; the copy has no browser coverage.
- **Prototype baseline**: covers collaboration only.
- **Lint and typecheck**: the ID is a string either way.
- **Review**: the ADR and the PR were reviewed against the `batchUpdate` contract (`requiredRevisionId` refuses a stale write), which is correct for an ID read seconds before. Nobody checked the `revisionId` field's own contract for an ID stored across days.
- **Manual checks with a real account**: items 1–3 ran within minutes of each write, inside the 24-hour guarantee and before the format change; item 7 was never run, and would not have caught a change that came weeks later.
- **Production signals**: each false set-aside was listed on the owner's backup page, but nothing counted them or alerted, and the worker logged no line for a set-aside, so the evidence had to be rebuilt from the database and Drive.

## Guardrails added

- **Test** — `apps/api/test/google.ts`: the fake's revision IDs can change format with no edit (`changeRevisionFormat`), a Drive rename updates the modified time as Drive does, and `afterFileRead` can edit a Doc between two of the worker's reads.
- **Test** — `apps/api/src/app.copy.db.test.ts`: "keeps writing a Doc nobody changed when Google changes its revision IDs" (fails on the old code) and "keeps an edit made between reading the Doc and writing it" (fails if the modified time is read before the revision).
- **Test** — `apps/api/src/app.together.db.test.ts`: "keeps writing Together Docs nobody changed, across new revision IDs and its own renames" (fails on the old code); the unrecorded-rename test now also guards that the time recorded for the rename reaches the write.
- Diagnostics, not a guardrail: `changedSince` in `apps/api/src/worker/copy.ts` logs the modified time and the recorded time each time it sets a Doc aside.

## Lessons

- Compare a vendor's identifier only within the contract of that field, not the contract of the call that consumes it.
- A fake that is more stable than the service it stands in for hides exactly the bugs that service's documentation warns about; model every documented "may change".
- A decision that moves a user's files needs a signal whose false positives are understood, and a log line with the evidence for it.
- A manual check run once, right after the write, cannot reveal behaviour that only appears hours or days later; when a contract has a time limit, test past it.
