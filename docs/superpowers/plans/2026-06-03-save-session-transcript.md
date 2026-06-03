# Save Session Transcript Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a user save a full migration-session report as a Markdown file, downloaded from both the `ValidateStep` done screen and the `HistoryDetailPage`.

**Architecture:** One new pure-ish service module (`src/services/transcript.ts`) owns transcript construction: a pure `buildTranscriptMarkdown` plus an async `gatherTranscriptInput` that pulls job/report/log/MDA from Dataverse and normalizes them. Both screens call the same path so output is identical. Browser download via a Blob object URL; no Dataverse writes.

**Tech Stack:** TypeScript, React 18, Vite. No test runner in this repo — verification is `npm run lint` (`tsc -b --noEmit`) plus a manual run-through. The builder is written as a pure function so Vitest tests can be added later in a separate PR.

**Spec:** `docs/superpowers/specs/2026-06-03-save-session-transcript-design.md`

---

## File Structure

- **Create:** `src/services/transcript.ts` — all transcript logic: types (`TranscriptInput`, `TranscriptReport`), `normalizeReport`, `parseActivityLog`, `makeTranscriptFilename`, `buildTranscriptMarkdown`, `gatherTranscriptInput`, `downloadTextFile`.
- **Modify:** `src/steps/ValidateStep.tsx` — add a "Save transcript" button + handler (uses in-memory `report` and live `playUrl` as overrides).
- **Modify:** `src/pages/HistoryDetailPage.tsx` — add a "Save transcript" button + handler (no overrides; pulls persisted data).

---

### Task 1: Create the transcript service module

**Files:**
- Create: `src/services/transcript.ts`

- [ ] **Step 1: Create `src/services/transcript.ts` with the full module**

```ts
/**
 * Builds a saveable Markdown transcript of a migration session — run summary,
 * per-table results, the activity log, and (if generated) the model-driven app
 * play URL. `buildTranscriptMarkdown` is pure (text in → Markdown out) so it can
 * be unit-tested without a DOM or Dataverse; `gatherTranscriptInput` does the I/O.
 */

import type { DataverseClient } from "./dataverseClient";
import type { ProgressEvent } from "./schemaCreator";
import { parseHelperMigrationReport, type ValidationReport } from "./validator";
import { statusLabel } from "../pages/statusFormat";

/** Normalized, builder-friendly view of a validation report. */
export interface TranscriptReport {
  totals: { expected: number; actual: number; rejected: number };
  tables: Array<{
    accessTable: string;
    dataverseTable: string;
    expected: number;
    actual: number;
    status: string;
  }>;
}

export interface TranscriptInput {
  job: { id: string; name: string; status: string; solution?: string; prefix?: string };
  report: TranscriptReport | null;
  events: ProgressEvent[];
  mdaPlayUrl: string | null;
  /** ISO timestamp; the pure builder formats it for display. */
  generatedAtIso: string;
}

/** Collapse a ValidationReport into the normalized shape the builder consumes. */
export function normalizeReport(src: ValidationReport | null): TranscriptReport | null {
  if (!src) return null;
  return {
    totals: { expected: src.totalExpected, actual: src.totalActual, rejected: src.totalRejected },
    tables: src.tables.map((t) => ({
      accessTable: t.accessTable,
      dataverseTable: t.dataverseTable,
      expected: t.expectedRows,
      actual: t.actualRows,
      status: t.status,
    })),
  };
}

/** Parse the stored NDJSON activity log into events (same fallback as the screens). */
export function parseActivityLog(ndjson: string | null): ProgressEvent[] {
  if (!ndjson) return [];
  return ndjson
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line) as ProgressEvent;
      } catch {
        return { kind: "log", message: line } as ProgressEvent;
      }
    });
}

const SLUG_MAX = 40;

/** `access-to-power-<slug>-<jobid8>.md`. */
export function makeTranscriptFilename(jobName: string, jobId: string): string {
  const slug =
    jobName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, SLUG_MAX) || "migration";
  return `access-to-power-${slug}-${jobId.slice(0, 8)}.md`;
}

function fmt(n: number): string {
  return n.toLocaleString();
}

/** "2026-06-03T14:32:10.123Z" → "2026-06-03 14:32 UTC". Falls back to the raw string. */
function formatStamp(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]} UTC` : iso;
}

function logLine(e: ProgressEvent): string {
  const prefix = e.severity === "error" ? "ERROR: " : e.severity === "warn" ? "WARN: " : "";
  return `${prefix}[${e.kind}] ${e.message}`;
}

/** Pure. Given a normalized input, produce the Markdown transcript. */
export function buildTranscriptMarkdown(input: TranscriptInput): string {
  const { job, report, events, mdaPlayUrl, generatedAtIso } = input;
  const lines: string[] = [];

  lines.push(`# Access to Power — Migration transcript`);
  lines.push("");
  lines.push(
    `**Job:** ${job.name}   ·   **Status:** ${job.status}   ·   **Saved:** ${formatStamp(generatedAtIso)}`,
  );
  lines.push("");

  lines.push(`## Summary`);
  lines.push("");
  if (report) {
    lines.push(`| Metric | Value |`);
    lines.push(`| --- | --- |`);
    lines.push(`| Expected rows | ${fmt(report.totals.expected)} |`);
    lines.push(`| Loaded rows | ${fmt(report.totals.actual)} |`);
    lines.push(`| Rejected | ${fmt(report.totals.rejected)} |`);
    lines.push(`| Solution / prefix | ${job.solution ?? "—"} / ${job.prefix ?? "—"} |`);
    if (mdaPlayUrl) lines.push(`| Model-driven app | ${mdaPlayUrl} |`);
  } else {
    lines.push(`No validation data.`);
    if (mdaPlayUrl) {
      lines.push("");
      lines.push(`Model-driven app: ${mdaPlayUrl}`);
    }
  }
  lines.push("");

  lines.push(`## Per-table results`);
  lines.push("");
  if (report && report.tables.length > 0) {
    lines.push(`| Access table | Dataverse table | Expected | Loaded | Status |`);
    lines.push(`| --- | --- | --- | --- | --- |`);
    for (const t of report.tables) {
      lines.push(
        `| ${t.accessTable} | ${t.dataverseTable} | ${fmt(t.expected)} | ${fmt(t.actual)} | ${t.status} |`,
      );
    }
  } else {
    lines.push(`No per-table results.`);
  }
  lines.push("");

  lines.push(`## Activity log`);
  lines.push("");
  if (events.length > 0) {
    lines.push("```");
    for (const e of events) lines.push(logLine(e));
    lines.push("```");
  } else {
    lines.push(`No activity recorded.`);
  }
  lines.push("");

  return lines.join("\n");
}

/**
 * Pull job + report + log + MDA result from Dataverse and normalize into a
 * TranscriptInput. `overrides` lets a caller substitute authoritative in-memory
 * values (the just-finished run's report and freshly-minted play URL). Each
 * tryGet* tolerates failure by resolving to null, so a partial record still saves.
 */
export async function gatherTranscriptInput(
  jobId: string,
  client: DataverseClient,
  overrides?: { report?: ValidationReport | null; mdaPlayUrl?: string | null },
): Promise<TranscriptInput> {
  const [job, rawReport, log, mda] = await Promise.all([
    client.getJob(jobId),
    client.tryGetMigrationReport(jobId).catch(() => null),
    client.tryGetMigrationLog(jobId).catch(() => null),
    client.tryGetMdaResult(jobId).catch(() => null),
  ]);

  const validation =
    overrides && "report" in overrides
      ? overrides.report ?? null
      : rawReport
        ? parseHelperMigrationReport(rawReport)
        : null;

  const mdaPlayUrl =
    overrides && "mdaPlayUrl" in overrides ? overrides.mdaPlayUrl ?? null : mda?.playUrl ?? null;

  return {
    job: {
      id: job.migrationJobId,
      name: job.name,
      status: statusLabel(job.status),
      solution: job.targetSolutionName,
      prefix: job.targetPublisherPrefix,
    },
    report: normalizeReport(validation),
    events: parseActivityLog(log),
    mdaPlayUrl,
    generatedAtIso: new Date().toISOString(),
  };
}

/** Trigger a browser download of text content (reuses the anchor-click idiom). */
export function downloadTextFile(filename: string, content: string, mime = "text/markdown"): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    URL.revokeObjectURL(url);
  }
}
```

- [ ] **Step 2: Type-check the module**

Run: `npm run lint`
Expected: PASS (no errors). This compiles the whole project with `tsc -b --noEmit`; a green run confirms every type/signature in `transcript.ts` matches the imported `DataverseClient`, `ProgressEvent`, `ValidationReport`, and `statusLabel`.

- [ ] **Step 3: Commit**

```bash
git add src/services/transcript.ts
git commit -m "feat: add migration session transcript builder"
```

---

### Task 2: Add "Save transcript" to ValidateStep

**Files:**
- Modify: `src/steps/ValidateStep.tsx`

- [ ] **Step 1: Add the transcript imports**

After the existing `import { generateModelDrivenApp } ...` line near the top, add:

```ts
import {
  gatherTranscriptInput,
  buildTranscriptMarkdown,
  downloadTextFile,
  makeTranscriptFilename,
} from "../services/transcript";
```

- [ ] **Step 2: Add save state + handler inside the component**

Immediately after the `mdaState` `useState` block (the one whose initial value is `{ kind: "idle" }`), add:

```ts
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  async function handleSaveTranscript() {
    if (!migrationJobId) return;
    setSaving(true);
    setSaveError(null);
    try {
      const client = getDataverseClient();
      const input = await gatherTranscriptInput(migrationJobId, client, {
        report,
        mdaPlayUrl: mdaState.kind === "done" ? mdaState.playUrl : null,
      });
      const md = buildTranscriptMarkdown(input);
      downloadTextFile(makeTranscriptFilename(input.job.name, input.job.id), md);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }
```

- [ ] **Step 3: Render the button and any save error in the footer**

Replace the footer block:

```tsx
      <div className="flex items-center justify-between pt-2">
        <Button variant="secondary" onClick={onBack}>
          Back
        </Button>
        <Button variant="primary" onClick={onRestart}>
          Start new migration
        </Button>
      </div>
```

with:

```tsx
      {saveError && <Alert intent="error">{saveError}</Alert>}

      <div className="flex items-center justify-between pt-2">
        <Button variant="secondary" onClick={onBack}>
          Back
        </Button>
        <div className="flex items-center gap-3">
          <Button
            variant="secondary"
            onClick={() => void handleSaveTranscript()}
            disabled={!migrationJobId || saving}
          >
            {saving ? "Saving…" : "Save transcript"}
          </Button>
          <Button variant="primary" onClick={onRestart}>
            Start new migration
          </Button>
        </div>
      </div>
```

(`Alert` and `getDataverseClient` are already imported in this file.)

- [ ] **Step 4: Type-check**

Run: `npm run lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/steps/ValidateStep.tsx
git commit -m "feat: save transcript from the migration done screen"
```

---

### Task 3: Add "Save transcript" to HistoryDetailPage

**Files:**
- Modify: `src/pages/HistoryDetailPage.tsx`

- [ ] **Step 1: Add the transcript imports**

After the existing `import { generateModelDrivenApp } from "../services/modelDrivenAppBuilder";` line, add:

```ts
import {
  gatherTranscriptInput,
  buildTranscriptMarkdown,
  downloadTextFile,
  makeTranscriptFilename,
} from "../services/transcript";
```

- [ ] **Step 2: Add save state + handler**

After the `mdaState` `useState` block in the component, add:

```ts
  const [saving, setSaving] = useState(false);

  async function handleSaveTranscript() {
    setSaving(true);
    setError(null);
    try {
      const client = getDataverseClient();
      const input = await gatherTranscriptInput(jobId, client);
      const md = buildTranscriptMarkdown(input);
      downloadTextFile(makeTranscriptFilename(input.job.name, input.job.id), md);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }
```

(`error`/`setError`, `getDataverseClient`, and `Button` are already present in this file.)

- [ ] **Step 3: Add the button to the header action row**

In the header, replace this block:

```tsx
          <div className="flex items-center gap-2 shrink-0">
            {mdaState.kind !== "done" && (
```

with:

```tsx
          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="secondary"
              onClick={() => void handleSaveTranscript()}
              disabled={loading || saving}
            >
              {saving ? "Saving…" : "Save transcript"}
            </Button>
            {mdaState.kind !== "done" && (
```

(Only the opening of the action-row `<div>` changes — the existing "Generate model-driven app" and "Re-run migration" buttons stay as-is after the new button.)

- [ ] **Step 4: Type-check**

Run: `npm run lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/pages/HistoryDetailPage.tsx
git commit -m "feat: save transcript from the history detail page"
```

---

### Task 4: Manual verification

**Files:** none (manual run-through). No test runner exists, so this is the behavioral check.

- [ ] **Step 1: Start the dev server**

Run: `npm run dev`
Expected: Vite serves the app locally (it uses `MockDataverseClient` outside Power Apps, which provides job/report/log from sessionStorage).

- [ ] **Step 2: Verify ValidateStep**

Drive a migration to the Validate step (or open a mock job that reaches it). Click **Save transcript**.
Expected: a file `access-to-power-<slug>-<jobid8>.md` downloads. Open it and confirm: title + Job/Status/Saved header; Summary table with expected/loaded/rejected/solution; Per-table results table; Activity log fenced block. If an MDA was generated, the "Model-driven app" row shows the play URL.

- [ ] **Step 3: Verify HistoryDetailPage**

Open History → a past job's detail page. Click **Save transcript**.
Expected: same file downloads with the persisted data. Button is disabled while the page is still loading.

- [ ] **Step 4: Verify empty/edge case**

Open a job detail with no report/log (e.g. a Draft job).
Expected: the file still downloads; Summary shows "No validation data.", Per-table shows "No per-table results.", Activity log shows "No activity recorded." — no crash, no error banner.

- [ ] **Step 5: Final build check**

Run: `npm run build`
Expected: `tsc -b` + `vite build` complete with no errors.

---

## Notes for the reviewer (PR to upstream)

- No new runtime or dev dependencies added.
- No Dataverse writes — save is a pure client-side download.
- `buildTranscriptMarkdown` is a pure function; adding Vitest + unit tests later is a clean, separate change.
