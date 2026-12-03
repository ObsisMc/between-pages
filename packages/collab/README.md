# @between-pages/collab

The pure collaboration model both apps share: the `Y.Text('body')` document, the server-side check of every edit, the clean baseline a new generation starts from, the batch digest, author derivation ([diary collaboration kernel](../../docs/adr/2026-10-26-diary-collaboration-kernel.md) D3, D4, D9, D11) and the grouping and numbering of writing rounds ([text-round-numbers](../../docs/adr/2026-12-01-text-round-numbers.md) D1, D3), with the rules for looking at them one at a time (D5) as decisions over numbers and times, which the editor and the read-only views of the web app share. Pure functions over Yjs values: no I/O, sessions, PG, HTTP or UI, so the API and the web app run the same rules.

## Public surface

Everything is exported from the package root (`src/index.ts`). Each sub-module owns one responsibility; `doc` is the shared model they all build on.

| Sub-module | Export | Contract |
| --- | --- | --- |
| `doc` | `BODY`, `createDiaryDoc()` | The one shared type name `'body'`; a document for normal running with garbage collection off, so deleted items keep their content for undo, unread anchors and the owner's archive. |
| `doc` | `ClientBindings` | `ReadonlyMap<clientID, userId>`: the server's record of who owns each Yjs clientID of one diary. |
| `validate` | `acceptBatch(candidate, updates, actor, bindings)` | Checks each update of one send batch, in order, then applies it to `candidate`, so later updates may depend on earlier ones. Returns `{ ok: true, delta, claimedClientIds }` or `{ ok: false, index, reason }` for the first failing update. Mutates `candidate`; after a rejection it holds a prefix and must be discarded. `delta` is re-encoded by Yjs from the accepted state, never the uploaded bytes. `claimedClientIds` are unbound clientIDs this batch binds to `actor`; the caller registers them in the commit transaction. |
| `validate` | `RejectReason` | Diagnostic detail for `EDIT_REJECTED`: `MALFORMED_UPDATE`, `FOREIGN_CLIENT_ID`, `FOREIGN_DELETE`, `CONTENT_NOT_ALLOWED`, `CONTROL_CHARACTER`, `FOREIGN_TYPE`, `MISSING_DEPENDENCY`. Not user text. |
| `baseline` | `buildBaseline(committed)` | Loads committed state into an isolated garbage-collecting document and re-encodes it: deleted text becomes `ContentDeleted`, every item keeps its ID. Returns `{ ok: true, baseline }` or `{ ok: false, problem }` (`DELETED_CONTENT_RETAINED` or `TEXT_CHANGED`), which the caller reports as `SHARE_OPEN_FAILED`. |
| `digest` | `batchDigest(batch, algorithm)`, `DIGEST_ALGORITHM`, `DigestAlgorithm`, `BatchIdentity` | sha256 over the canonical bytes of `{ generationId, epochId, operations: [{ operationId, updateSha256 }] }`. Algorithm 1: the algorithm byte, then length-prefixed fields: generation, an epoch flag with the epoch, member count, and each member's ID and hash in order. A retry is compared using the algorithm stored with its commit. |
| `digest` | `sha256(bytes)` | SHA-256 via Web Crypto, available in Node and browsers alike. |
| `authorship` | `authorRuns(doc, bindings)`, `AuthorRun` | Visible text in document order as `{ author, client, clock, text }` runs, each one clientID with consecutive clocks. Throws if a visible clientID has no binding. |
| `authorship` | `insertedRanges(stateVector, updates)`, `CharacterRange` | For each update of an accepted batch, in order, the characters it newly inserts as `{ client, clock, length }` runs (clocks count UTF-16 code units, as Yjs does). `stateVector` is the document's before the batch. Re-sent items and deletion placeholders yield nothing. The API stores one row per run with the operation's ID, which gives every character its written time (kernel D15). |
| `rounds` | `ROUND_GAP`, `groupRounds(times)` | 30 minutes. Each write's round key, by index, from the server's receipt times in milliseconds (any order): a pause longer than `ROUND_GAP` since the previous write in time order starts the next key; keys start at 0 and grow with time, whoever wrote (D1). |
| `rounds` | `numberRounds(runs)`, `RoundRun`, `NumberedRun` | Visible text in document order as `{ author, text, key }` (`key` null when unknown) → per run `{ round, mark }`: the displayed round from 1 or `null`, and the UTF-16 offset in its text after which its passage's number goes, or `null` (D3). Small edits (whitespace only, unknown key, or under 3 code points besides whitespace with only the same author's fragments beside them; the text's start and end count as no neighbour) take no number; rounds are numbered in key order without gaps; fewer than two numbered rounds number nothing. |
| `rounds` | `keyRuns(runs, ranges, unkeyed?)`, `KeyedRange`, `KeyedPiece` | Visible author runs (as `authorRuns` gives them) split where their characters' keys change, in document order, ready for `numberRounds`: a character takes the key of the `{ client, clock, length, key }` range holding it, else `unkeyed(author)` (the browser's own unconfirmed text), else `null`. The editor and the read-only text use it on the server's keys. |
| `rounds` | `tucksRoundNumber(char)` | Whether a number after `char` moves back into its empty right half: the full-width punctuation Chinese fonts draw in the left half (`。，、；：！？` and closing brackets), not quotation marks, whose width depends on the font. The editor, the feed and the history view use it on the character before each number. |
| `rounds` | `roundFocus(rounds)`, `inRoundFocus(round, focus)`, `RoundFocus` | The rounds looked at (text-round-numbers D5): `roundFocus` spans the given displayed rounds from the earliest to the latest, null when none is a number; `inRoundFocus` is whether a round is inside it, the only rounds tinted and numbered. The editor, the feed and the history view use it alike. |
| `rounds` | `nearestRound(rounds, index)`, `passageToReveal(passages, view)`, `Extent` | `nearestRound`: of displayed rounds in text order, the one at `index`, else the nearest numbered one before it, else after it, else null (where a drag from a small edit starts). `passageToReveal`: given the vertical extents of a looked-at round's passages and of the visible area, null while any of them shows even in part, else the index of the closest one, to scroll to (D5 位置提示). |
| `rounds` | `createRoundSteps()`, `RoundSteps`, `StepPoint`, `StepWheel`, `ROUND_HOLD_MS`, `ROUND_REST_MS` | The gestures that step through rounds (text-round-numbers D5, rest-then-wheel-rounds D1, drag-right-for-later D1: a drag rightwards is later), one per text, as decisions over positions in CSS pixels and event times in milliseconds; the caller listens, finds the rounds under the events and draws. Wheel: `pointed(point)` follows the mouse, a move past 8 px from where it rests starting a new rest and ending a hold (true then); `left()` ends both (mouse gone, Escape); the caller's timer calls `rest(time, round, count)` `ROUND_REST_MS` (500 ms) after a move or a scroll, which starts a hold at `round` once the mouse has rested that long on a numbered character of a text of two rounds or more (`held()`); `wheel(event, count)` without a hold gives null to scroll and restarts the rest (the text moved under the mouse), with one the round to look at, the event to be cancelled: down is later, one per mouse notch (a pixel delta of 40 or more, or any line or page delta) and one per run of smaller deltas with no pause over 150 ms and no turn (a trackpad swipe with its inertia), clamped to the first and last; `ctrlKey` (pinch zoom) and mostly sideways events scroll. Touch: `touchStart(point, round, count, width)` from a character's `nearestRound` (null off the text), not within 20 px of the left edge; `touchMove(point)` gives null until the finger has gone 8 px sideways, more than up or down, within `ROUND_HOLD_MS` (500 ms, the system's long press), and for ever if it went 8 px up or down first or waited; then the round dragged to, leftwards later, one per `width / count` px within 24–44, clamped; `touchEnd()` is true when a drag ended. |
| `rounds` | `roundMarks(runs)` | Where each passage's number goes for runs already numbered: unnumbered runs are skipped, neighbouring numbered runs of one author and round form one passage, its number goes after its last non-whitespace character. `numberRounds` uses it; the history view uses it on the server's numbered runs. |

## Invariants

- A new character's clientID is bound to the actor, or is unbound and gets claimed for the actor; a deletion covers only the actor's characters (kernel invariants 2, 3; attack tests).
- Accepted content is `ContentString` (no C0 control character except `\n` and `\t`, no DEL) or `ContentDeleted`, always in the `body` root type. Formatting, embeds, nested types, attributes, other root types and references to unknown items are rejected; nothing is left in Yjs's pending queue (tested).
- Items the candidate already has are skipped without an owner check, and are never in `delta`: re-sent raw bytes may carry deleted private text, but the delta and the accepted state never do (invariant 12, tested).
- A baseline is returned only after its self-check: deleted items carry only `ContentDeleted`, and the visible text equals the source's (invariant 18, tested).
- A baseline keeps every visible character's ID and author (invariant 18; multi-client property test over several generations).
- Algorithm 1's digest bytes never change; a new layout is a new `DigestAlgorithm` (golden-value test).
- No I/O, clock or environment access; the only randomness is the clientID Yjs gives each new document.
- Round numbers depend only on the runs' authors, texts and keys, so the API and the web app number one version the same way (text-round-numbers invariant 1); groups use only the given times, never a clock (invariant 3). Rounds start from 1 without gaps, and one numbered round shows none (invariant 5); small edits take no number (invariant 6). Tested in `rounds.test.ts`.
- One round is looked at at a time, or the span of a selection; nothing marks the rounds beside it (invariant 9). The steps never cancel a gesture they do not take: the wheel only once the mouse rested 500 ms on a numbered character and until it moves 8 px or leaves (rest-then-wheel-rounds invariants 1–4), a finger only once it went sideways first before the long press, never from the left edge (invariant 10). Tested in `rounds.test.ts`.
- Sub-modules import only `doc` and `yjs`, never each other; `doc` imports no sub-module; `rounds` imports nothing (`verify-dependency-direction`).

## Allowed dependencies

- May import: `yjs` (exact version, matching the apps); `vitest` in tests only.
- Must not import: `apps/*`, `@between-pages/contracts`, Node built-ins, or anything under `prototypes/` ([architecture](../../docs/architecture.md#dependency-direction), `verify-dependency-direction`).

## How to test

```sh
npx vitest run --project collab
```

- Tier: unit, see [docs/testing.md](../../docs/testing.md#tiers). Each sub-module has its own `*.test.ts`. `src/kernel.test.ts` runs cross-sub-module behavior through the package root: generation switches, raw replays and a seeded multi-client property test (12 seeds, 4 generations each).
- Tests carry `[adr:diary-collaboration-kernel#N]` for the invariant they verify.

## Known limitations

- Browsers do not say which wheel events are a trackpad's inertia (WebKit bug 150020, Mozilla bug 1223414), so `createRoundSteps` guesses by pauses and sizes: two swipes with no pause between them step once, a mouse wheel whose notches give small pixel deltas steps once per quick spin, and a trackpad swipe that starts with a delta of 40 px or more counts its large events as notches.

- Each update passed to `acceptBatch` must be one Yjs transaction as emitted by the `update` event. A state diff (`encodeStateAsUpdate(doc, vector)`) carries the whole delete set, including the other author's deletions, and is rejected as `FOREIGN_DELETE`.
- The canonical batch bytes live here, not in `packages/contracts`, so web and API share one implementation; contracts will own only the wire fields.
- Baselines remove deleted text but keep structure: clientIDs, clocks and deletion lengths can still hint at edit volume (kernel D4).
- The API uses it since kernel phase 2; the web app's editor binding since phase 3.
