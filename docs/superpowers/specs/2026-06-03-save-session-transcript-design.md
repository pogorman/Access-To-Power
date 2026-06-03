# Save session transcript — design

**Date:** 2026-06-03
**Status:** Approved (pending spec review)
**Branch:** `feature/save-session-transcript`

## Problem

When a user finishes converting an Access database — and optionally generating a
model-driven app — there is no way to keep a record of what happened. The activity
log is visible on screen (live in `MigrateStep`, historically in `HistoryDetailPage`)
but cannot be saved. Users want a self-contained, shareable artifact of the run they
can hand to a colleague or attach to a ticket.

## Goal

Let the user save a **full session report** of a migration run as a **Markdown file**,
downloaded to their machine, from **both** the done screen (`ValidateStep`) and the
historical detail screen (`HistoryDetailPage`).

Non-goals (YAGNI):
- No write back to Dataverse (no annotation/attachment creation).
- No alternate formats (txt/JSON) in this iteration.
- No capture of transient model-driven-app progress lines (they are not persisted;
  only the resulting play URL is).

## Decisions

| Question | Decision |
| --- | --- |
| Content | Full session report: run summary + per-table results + activity log + MDA play URL |
| Format | Markdown (`.md`) |
| Destination | Browser download (client-side only) |
| Surfaces | `ValidateStep` and `HistoryDetailPage` |

## Architecture

A single new module, `src/services/transcript.ts`, owns transcript construction.
Both screens call it, guaranteeing identical output.

### Exports

```ts
export interface TranscriptInput {
  job: {
    id: string;
    name: string;
    status: string;       // human-readable label, e.g. "Succeeded"
    solution?: string;
    prefix?: string;
  };
  report: TranscriptReport | null;  // normalized totals + per-table rows (see below)
  events: ProgressEvent[];          // parsed activity-log lines
  mdaPlayUrl: string | null;
  generatedAtIso: string;       // caller supplies — keeps the builder pure/deterministic
}

/** Pure. No I/O. The unit-test surface. */
export function buildTranscriptMarkdown(input: TranscriptInput): string;

/** Pulls job + report + log + MDA result from Dataverse and normalizes them.
 *  `overrides` lets a caller substitute authoritative in-memory values
 *  (e.g. the just-finished run's report and freshly-minted play URL). */
export async function gatherTranscriptInput(
  jobId: string,
  client: DataverseClient,
  overrides?: Partial<Pick<TranscriptInput, "report" | "mdaPlayUrl">>,
): Promise<TranscriptInput>;

/** Reuses the existing anchor-click idiom via a Blob object URL. */
export function downloadTextFile(filename: string, content: string, mime?: string): void;
```

`gatherTranscriptInput` makes the same calls `HistoryDetailPage.load()` already makes:
`getJob`, `tryGetMigrationReport`, `tryGetMigrationLog` (parsed NDJSON →
`ProgressEvent[]`), `tryGetMdaResult`. Each `tryGet*` already tolerates failure by
returning `null`; a missing piece simply omits its section. The numeric job status
from `getJob` is converted to a label via the existing `statusLabel` helper before it
enters `TranscriptInput`.

### Report shape reconciliation

Both screens route through `gatherTranscriptInput`, so the builder only ever sees one
shape. `gatherTranscriptInput` runs the raw migration report through the canonical
`parseHelperMigrationReport` (the same parser `MigrateStep` uses) to get a
`ValidationReport`; `ValidateStep` passes its in-memory `ValidationReport` as an
override. A single `normalizeReport(src: ValidationReport | null)` then collapses that
into the builder's normalized shape:

```ts
interface TranscriptReport {
  totals: { expected: number; actual: number; rejected: number };
  tables: Array<{
    accessTable: string;
    dataverseTable: string;
    expected: number;
    actual: number;
    status: string;
  }>;
}
```

The pure builder only ever sees `TranscriptReport`. (`HistoryDetailPage`'s own
`ReportShape` state is left untouched — the save handler calls `gatherTranscriptInput`
rather than reusing that state, which keeps both surfaces on one identical path.)

The activity-log NDJSON parsing (`split` → `JSON.parse` per line, falling back to a
`{ kind: "log", message }` event) is duplicated today in both `MigrateStep` and
`HistoryDetailPage`. This module centralizes it in one parse helper that
`gatherTranscriptInput` uses; the screens are left as-is for this iteration (no
unrelated refactor), but the helper is available for later consolidation.

## Markdown output

```
# Access to Power — Migration transcript

**Job:** Northwind   ·   **Status:** Succeeded   ·   **Saved:** 2026-06-03 14:32 UTC

## Summary

| Metric | Value |
| --- | --- |
| Expected rows | 1,240 |
| Loaded rows | 1,240 |
| Rejected | 0 |
| Solution / prefix | NorthwindSol / nw |
| Model-driven app | https://…/play/… |

## Per-table results

| Access table | Dataverse table | Expected | Loaded | Status |
| --- | --- | --- | --- | --- |
| Orders | nw_order | 830 | 830 | ok |
| Customers | nw_customer | 410 | 410 | ok |

## Activity log

```
[phase] Saving migration plan…
[table:start] Orders…
WARN: [column] Column "Photo" (OLE) dropped
[phase] Validating row counts…
```
```

Rules:
- The "Model-driven app" summary row appears only when `mdaPlayUrl` is non-null.
- Log lines render as `[kind] message`. Severity `warn`/`error` is prefixed
  `WARN:` / `ERROR:` so the text is readable without color.
- The activity log is fenced so it renders monospaced and is copy-pasteable.

## UI integration

### `ValidateStep`
- Add a secondary **"Save transcript"** button in the footer, beside
  **"Start new migration"**.
- On click: `gatherTranscriptInput(jobId, client, { report, mdaPlayUrl: mdaState.kind === "done" ? mdaState.playUrl : null })`
  → `buildTranscriptMarkdown` → `downloadTextFile`. Passing `report` and the live
  `playUrl` as overrides uses the authoritative just-finished values rather than a
  re-fetch race.
- Disabled when `!migrationJobId`.

### `HistoryDetailPage`
- Add the same **"Save transcript"** button to the header action row, near
  **"Re-run migration"**.
- The save handler calls `gatherTranscriptInput(jobId, client)` with no overrides,
  then `buildTranscriptMarkdown` → `downloadTextFile`. This re-reads the persisted
  job/report/log/MDA on click (a handful of cheap reads on a user action) so its output
  is identical to `ValidateStep`'s, rather than reusing the page's `ReportShape` state.
- Disabled while `loading`.

### Filename
`access-to-power-<job-name-slug>-<jobid8>.md`, where `<jobid8>` is the first 8 chars
of the job id. Slug lowercases and replaces non-alphanumerics with `-`.

## Error handling & edge cases

- Empty or missing activity log → "No activity recorded." section; never throws.
- Missing report → "No validation data." summary/table; never throws.
- `gatherTranscriptInput` swallows per-source failures (consistent with existing
  `.catch(() => null)` usage) so a partial record still saves.
- Download failure (blocked object URL) falls back to the same `try/catch` the
  existing launch idiom uses; surfaced as an inline error on the calling screen.

## Testing

Per TDD, tests precede implementation. The pure `buildTranscriptMarkdown` is the
primary surface — no DOM or Dataverse mocking required:

- Clean run (no warnings/dropped columns) → summary + tables + log present, no MDA row.
- Run with warnings, dropped columns, rejected rows → reflected in per-table status.
- Run with a generated MDA → "Model-driven app" row present with the URL.
- Empty log and/or null report → placeholder sections, no throw.
- Filename slug generation → handles spaces, punctuation, casing.

`gatherTranscriptInput` gets a lighter test against a fake `DataverseClient` (the
codebase already has a fake/local client variant) asserting overrides win over
fetched values.

## Out of scope / future

- Attaching the transcript to the Dataverse job as an annotation.
- Additional formats (plain text, JSON) — the pure builder makes adding a
  `buildTranscriptJson` trivial later.
- Including live MDA progress lines (would require persisting them first).
