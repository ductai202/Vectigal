import { ApiError, Schema } from '../api/api';
import { Language } from '../core/language';
import { Texts } from '../core/texts';

export const MAX_EVALUATION_BYTES = 1_048_576;

export function shortHash(sha256: string): string {
  return sha256.slice(0, 8);
}

export function statusTagClass(status: string | null | undefined): string {
  switch (status) {
    case 'passed':
      return 'go';
    case 'failed':
      return 'warn';
    case 'error':
      return 'error';
    default:
      return '';
  }
}

export function statusText(status: string | null | undefined, t: Texts): string {
  switch (status) {
    case 'passed':
      return t.evaluations.passed;
    case 'failed':
      return t.evaluations.failed;
    case 'error':
      return t.evaluations.error;
    default:
      return t.evaluations.missingCase;
  }
}

export function checkKindLabel(kind: string, t: Texts): string {
  return t.evaluations.checkKinds[kind] ?? kind;
}

export function formatLatency(ms: number, language: Language): string {
  return `${language.number(ms)} ms`;
}

export function formatLatencyDelta(ms: number, language: Language): string {
  if (ms > 0) {
    return `+${language.number(ms)} ms`;
  }
  return `${language.number(ms)} ms`;
}

export function formatCostDelta(microUsd: number, language: Language): string {
  if (microUsd > 0) {
    return `+${language.money(microUsd)}`;
  }
  return language.money(microUsd);
}

export function runTargetText(
  run: Pick<Schema['EvaluationSummary'], 'model' | 'prompt_id' | 'prompt_version' | 'prompt_environment'>,
  t: Texts,
): string {
  const parts: string[] = [run.model];
  if (run.prompt_id) {
    let promptPart = run.prompt_id;
    if (run.prompt_version != null) {
      promptPart += ` ${t.prompts.versionShort(run.prompt_version)}`;
    }
    if (run.prompt_environment) {
      promptPart += ` (${t.prompts.env[run.prompt_environment] ?? run.prompt_environment})`;
    }
    parts.push(promptPart);
  } else if (run.prompt_version != null) {
    parts.push(t.prompts.version(run.prompt_version));
  }
  return parts.join(' · ');
}

export function runOptionLabel(run: Schema['EvaluationSummary'], language: Language, t: Texts): string {
  return `${run.test_set_name} — ${runTargetText(run, t)} (${language.date(run.created_at)} ${language.time(run.created_at)})`;
}

export function compareRunLabels(
  baseline: Schema['EvaluationSummary'],
  candidate: Schema['EvaluationSummary'],
  t: Texts,
): { baseline: string; candidate: string } {
  const a = runTargetText(baseline, t);
  const b = runTargetText(candidate, t);
  if (a !== b) {
    return { baseline: a, candidate: b };
  }
  return {
    baseline: `${a} (${baseline.id})`,
    candidate: `${b} (${candidate.id})`,
  };
}

export function validationMessage(error: ApiError): string {
  return Object.values(error.fields).flat()[0] || error.message;
}

export interface CheckSummary {
  kind: string;
  passed: number;
  failed: number;
  details: string[];
}

export function summarizeCaseChecks(c: Schema['EvaluationCase']): { checks: CheckSummary[]; errorCodes: string[] } {
  const byKind = new Map<string, CheckSummary>();
  const errorCodes = new Set<string>();

  for (const run of c.runs) {
    if (run.error_code) {
      errorCodes.add(run.error_code);
    }
    for (const chk of run.checks ?? []) {
      let entry = byKind.get(chk.kind);
      if (!entry) {
        entry = { kind: chk.kind, passed: 0, failed: 0, details: [] };
        byKind.set(chk.kind, entry);
      }
      if (chk.passed) {
        entry.passed++;
      } else {
        entry.failed++;
      }
      if (chk.detail && !entry.details.includes(chk.detail)) {
        entry.details.push(chk.detail);
      }
    }
  }

  return {
    checks: [...byKind.values()],
    errorCodes: [...errorCodes],
  };
}

export function caseRequestIds(c: Schema['EvaluationCase']): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const run of c.runs) {
    if (run.request_id && !seen.has(run.request_id)) {
      seen.add(run.request_id);
      ids.push(run.request_id);
    }
  }
  return ids;
}

export function lanePercentages(
  summary: Pick<Schema['EvaluationSummary'], 'total_cases' | 'passed_cases' | 'failed_cases' | 'error_cases'>,
): {
  passed: number;
  failed: number;
  errors: number;
} {
  const total = summary.total_cases;
  if (total <= 0) {
    return { passed: 0, failed: 0, errors: 0 };
  }
  const passed = (summary.passed_cases / total) * 100;
  const failed = (summary.failed_cases / total) * 100;
  const errors = (summary.error_cases / total) * 100;
  return { passed, failed, errors };
}
