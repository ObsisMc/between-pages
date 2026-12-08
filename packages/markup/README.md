# @between-pages/markup

The one judge of Markdown formatting both apps share ([markdown-formatting](../../docs/adr/2026-12-06-markdown-formatting.md) D4): which characters of a text are effective formats and markers, by standard CommonMark and GFM regardless of who wrote them (D3). The editor, the reading views, the server's unread and round inputs, the Google Docs copies and the email previews all take their formatting from here, so the same text looks the same everywhere (invariant 3).

## Public surface

Everything is exported from the package root (`src/index.ts`).

| Export | Contract |
| --- | --- |
| `markup(text, previous?)` → `Markup` | Parses `text` as one Markdown document with `@lezer/markdown` (CommonMark plus GFM strikethrough, bare autolinks and task lists) and returns only the effective formats. `lines`: every `\n`-separated line `[from, to)` with its `Block` or null; `inlines`: each inline format `[from, to)` with its `markers`, sorted by `from`; `markers`: every effective marker of both, sorted and merged, which displays hide and which is not body text (D9). With `previous`, a result for an earlier version of the text, only the part near the change is parsed again (D4); the result equals a fresh parse. Never throws. |
| `portable(text, from?, to?)` | The text for other Markdown tools (D1): two spaces before each line break inside a paragraph (a quote's or a list item's later lines too), none before an empty line, after a heading or a rule, between list items, where the line already ends in a hard break, or inside inline code. With `from` and `to`, that part only, judged as part of the whole text (a copied selection). |
| `withoutHardBreaks(text)` | Pasted text back as the app keeps it (D1): two or more spaces, or an odd run of backslashes' last one, before a `\n` dropped; everything else unchanged. |
| `stripMarkers(text, markers?)` | The text without its effective markers (default: `markup(text).markers`), for list excerpts and email previews (D8, D9). |
| `blankMarkers(text, markers, offset?)` | The text with every character of `markers` turned into a space, length and indexes kept, for writing-round numbering (D9); `offset` is where `text` starts in the text `markers` index. |
| `Markup`, `Line`, `Block`, `BlockKind`, `Inline`, `InlineKind`, `Range` | `Block`: `kind` (`heading`, `bullet`, `ordered`, `task`, `quote`, `rule`), `level` (heading 1–3, list nesting from 1), `quote` (how many quotes hold the line), `continued` (a list item's later line, without a marker of its own), `label` (an ordered item's `1.`), `checked` and `box` (a task's `[ ]`), and `markers` (leading markers with the indentation and the spaces after them, a heading's closing `#`s, a whole rule). `Inline`: `kind` (`strong`, `emphasis`, `strikethrough`, `code`, `link`, `autolink`, `escape`), `markers`, and `href` for links. |

What counts (D2): `**` `*` `_` emphasis, `~~` strikethrough, single-line inline code, `[text](https://…)` links, bare `http(s)://` autolinks, ATX headings (`####`–`######` as level 3), `-` `*` `+` and `1.` lists, `- [ ]` tasks, `>` quotes, `---` `***` `___` rules, backslash escapes (the backslash is a marker, also a line-ending one). Everything else is plain text: fenced and indented code blocks, inline code over lines, tables, images (a link after `!`), link definitions and reference links, raw HTML, entities, Setext headings, footnotes, `==highlight==`.

## Invariants

- Only effective formats are returned; an unpaired or switched-off marker is plain text and is never in `markers` (ADR invariant 5, tested).
- A format's content is never in `markers`; the only non-marker characters hidden are a link's address, which is a whole ASCII http(s) URL without title or angle brackets, so Chinese text is never hidden (invariants 5, 9; tested).
- The result depends on the text alone: no author, clock or environment (invariants 3, 4; tested), and the incremental parse equals a fresh one (tested).
- Every `\n` ends a line of `lines`; formats add styles and never merge or reorder lines (invariant 6, tested).
- `portable` only inserts spaces before `\n`: `withoutHardBreaks(portable(text))` is `text` when no line of `text` ended in a hard break (invariant 2, tested).
- Both apps use this exact `@lezer/markdown` version, so the server and the browser judge the same text alike; upgrading it upgrades both at once and needs this package's tests to pass.

## Allowed dependencies

- May import: `@lezer/markdown`, `@lezer/common` (exact versions); `vitest` in tests only.
- Must not import: `apps/*`, other packages, Node built-ins, or anything under `prototypes/` ([architecture](../../docs/architecture.md#dependency-direction), `verify-dependency-direction`).

## How to test

```sh
npx vitest run --project markup
```

- Tier: unit, see [docs/testing.md](../../docs/testing.md#tiers). `src/markup.test.ts` covers every row of D2's table and the switched-off syntax, the cases of D3, links that must stay plain, HTML and `javascript:` links, line breaks and lazy lines, the incremental parse, `portable` with its round trip through `withoutHardBreaks`, `stripMarkers` and `blankMarkers`.

## Known limitations

- A heading inside a list item shows as the list item; a line has one block kind.
- Formats are judged on the whole text, so editing one line can change how later lines read (an unclosed `**`, a list that a line now continues), as in any Markdown tool.
- CommonMark's flanking rules apply to Chinese as to any text: a closing `**` right after punctuation such as `。` and right before a letter does not close (`**好。**的` stays plain, `**好**。的` is bold). An unmarked line after a list item or quote line belongs to it (a lazy continuation).
