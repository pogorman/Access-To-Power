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

/** Escape characters that would break a Markdown table cell. */
function cell(s: string): string {
  return s.replace(/\|/g, "\\|");
}

/**
 * "2026-06-03T14:32:10.123Z" → "2026-06-03 14:32 UTC". Falls back to the raw string.
 * The "UTC" suffix is only correct for `Date.prototype.toISOString()` output (always Z);
 * callers passing an offset ISO string would be mislabeled.
 */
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
    lines.push(`| Solution / prefix | ${cell(job.solution ?? "—")} / ${cell(job.prefix ?? "—")} |`);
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
        `| ${cell(t.accessTable)} | ${cell(t.dataverseTable)} | ${fmt(t.expected)} | ${fmt(t.actual)} | ${cell(t.status)} |`,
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
