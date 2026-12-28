import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { EvaluationComparePage } from './evaluation-compare';

const COMPARE_PATH = '/tenants/ten_1/projects/prj_1/evaluations/evl_1/compare/evl_2';
const HASH_A = 'a'.repeat(64);

const BASELINE = {
  id: 'evl_1',
  project_id: 'prj_1',
  test_set_name: 'router-questions',
  test_set_sha256: HASH_A,
  model: 'chat-default',
  prompt_id: 'prm_1',
  prompt_environment: 'production',
  prompt_version: 7,
  repeat: 1,
  incomplete: false,
  stop_reason: null,
  total_cases: 50,
  passed_cases: 46,
  failed_cases: 4,
  error_cases: 0,
  total_requests: 50,
  median_latency_ms: 1900,
  cost_micro_usd: 305_000,
  cost_requests_found: 49,
  started_at: '2026-12-26T09:00:00Z',
  finished_at: '2026-12-26T09:05:00Z',
  uploader_issuer: 'https://idp.test',
  uploader_subject: 'lan',
  created_at: '2026-12-26T09:06:00Z',
};

const CANDIDATE = {
  ...BASELINE,
  id: 'evl_2',
  prompt_version: 8,
  passed_cases: 46,
  failed_cases: 3,
  error_cases: 1,
  median_latency_ms: 1700,
  cost_micro_usd: 260_000,
  cost_requests_found: 48,
  created_at: '2026-12-27T09:06:00Z',
};

const COMPARE_VIEW = {
  test_set_name: 'router-questions',
  test_set_sha256: HASH_A,
  baseline: BASELINE,
  candidate: CANDIDATE,
  worse: [
    {
      id: 'refund-after-60-days',
      category: 'worse',
      baseline_status: 'passed',
      candidate_status: 'failed',
      baseline_passed_runs: 1,
      baseline_failed_runs: 0,
      baseline_error_runs: 0,
      candidate_passed_runs: 0,
      candidate_failed_runs: 1,
      candidate_error_runs: 0,
      baseline_median_latency_ms: 1800,
      candidate_median_latency_ms: 1950,
      baseline_failed_checks: [],
      candidate_failed_checks: ['not_contains'],
      baseline_error_code: null,
      candidate_error_code: null,
    },
    {
      id: 'two-questions',
      category: 'worse',
      baseline_status: 'passed',
      candidate_status: 'failed',
      baseline_passed_runs: 1,
      baseline_failed_runs: 0,
      baseline_error_runs: 0,
      candidate_passed_runs: 0,
      candidate_failed_runs: 1,
      candidate_error_runs: 0,
      baseline_median_latency_ms: 1700,
      candidate_median_latency_ms: 1650,
      baseline_failed_checks: [],
      candidate_failed_checks: ['tool_call'],
      baseline_error_code: null,
      candidate_error_code: null,
    },
  ],
  better: [
    {
      id: 'wrong-product',
      category: 'better',
      baseline_status: 'failed',
      candidate_status: 'passed',
      baseline_passed_runs: 0,
      baseline_failed_runs: 1,
      baseline_error_runs: 0,
      candidate_passed_runs: 1,
      candidate_failed_runs: 0,
      candidate_error_runs: 0,
      baseline_median_latency_ms: 2100,
      candidate_median_latency_ms: 1600,
      baseline_failed_checks: ['json_schema'],
      candidate_failed_checks: [],
      baseline_error_code: null,
      candidate_error_code: null,
    },
  ],
  errors: [
    {
      id: 'rate-limited-case',
      category: 'error',
      baseline_status: 'passed',
      candidate_status: 'error',
      baseline_passed_runs: 1,
      baseline_failed_runs: 0,
      baseline_error_runs: 0,
      candidate_passed_runs: 0,
      candidate_failed_runs: 0,
      candidate_error_runs: 1,
      baseline_median_latency_ms: 1400,
      candidate_median_latency_ms: 500,
      baseline_failed_checks: [],
      candidate_failed_checks: [],
      baseline_error_code: null,
      candidate_error_code: 'rate_limited',
    },
  ],
  changed_cases: [],
  unchanged_passed: 43,
  unchanged_failed: 2,
  cost_delta_micro_usd: -45_000,
  latency_delta_ms: -200,
};

async function open(body: object = COMPARE_VIEW, status = 200) {
  const screen = await Screen.open(EvaluationComparePage, {
    tenant: 'ten_1',
    project: 'prj_1',
    evaluation: 'evl_1',
    other: 'evl_2',
  });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me('tenant_viewer'));
  await screen.answer('/tenants/ten_1', TENANT);
  await screen.answer(COMPARE_PATH, body, status);
  return screen;
}

describe('EvaluationComparePage', () => {
  it('shows worse cases first, errors in a separate section, cost/latency table with ledger coverage, and sample-size note', async () => {
    const screen = await open();

    // Headline & lanes
    expect(document.querySelector('[data-testid="compare-headline"]')?.textContent?.trim()).toBe('2 cases got worse');
    expect(screen.text).toContain('router-questions');
    expect(screen.text).toContain('1 case got better.');
    expect(document.querySelectorAll('[data-testid="compare-lanes"] .eval-bar').length).toBe(2);

    // Changed cases table: worse FIRST, then better, and NO error cases mixed in
    const changedRows = [...document.querySelectorAll('[data-testid="changed-cases-table"] tbody tr')];
    expect(changedRows.length).toBe(3);
    expect(changedRows[0].textContent).toContain('refund-after-60-days');
    expect(changedRows[0].textContent).toContain('Worse');
    expect(changedRows[1].textContent).toContain('two-questions');
    expect(changedRows[1].textContent).toContain('Worse');
    expect(changedRows[2].textContent).toContain('wrong-product');
    expect(changedRows[2].textContent).toContain('Better');
    expect(document.querySelector('[data-testid="changed-cases-table"]')!.textContent).not.toContain(
      'rate-limited-case',
    );

    // Errors section shown apart from pass/fail
    const errorsSection = document.querySelector('[data-testid="errors-section"]')!;
    expect(errorsSection.textContent).toContain('Technical errors are shown apart from test failures.');
    expect(errorsSection.textContent).toContain('rate-limited-case');
    expect(errorsSection.textContent).toContain('rate_limited');

    // Cost and time table with ledger request counts and deltas
    const costTable = document.querySelector('[data-testid="cost-time-table"]')!;
    expect(costTable.textContent).toContain('$0.305');
    expect(costTable.textContent).toContain('49 of 50 requests found');
    expect(costTable.textContent).toContain('$0.26');
    expect(costTable.textContent).toContain('48 of 50 requests found');
    expect(costTable.textContent).toContain('-$0.045');
    expect(costTable.textContent).toContain('1,900 ms');
    expect(costTable.textContent).toContain('1,700 ms');
    expect(costTable.textContent).toContain('-200 ms');

    // Statistical sample-size note
    const note = document.querySelector('[data-testid="sample-size-note"]')!;
    expect(note.textContent).toContain('With 50 cases');
    expect(note.textContent).toContain('small test sets show clear mistakes, not small differences');
  });

  it('shows No cases got worse and empty states when nothing changed and there are no errors', async () => {
    const screen = await open({
      ...COMPARE_VIEW,
      worse: [],
      better: [],
      errors: [],
    });
    expect(document.querySelector('[data-testid="compare-headline"]')?.textContent?.trim()).toBe('No cases got worse');
    expect(screen.text).toContain('No cases changed between passed and failed.');
    expect(screen.text).toContain('No technical errors in either run.');
  });

  it('handles 409 Conflict for mismatched test sets cleanly with a link back to Evaluations', async () => {
    const screen = await open(
      { detail: 'Cannot compare evaluations from different test sets. Both runs must have the same test_set_sha256.' },
      409,
    );
    expect(screen.text).toContain('Cannot compare these runs');
    expect(screen.text).toContain('Both runs must have the same test_set_sha256.');
    const back = screen.button('Back to evaluations') as unknown as HTMLAnchorElement;
    expect(back).toBeDefined();
    expect(back.getAttribute('href')).toBe('/tenants/ten_1/projects/prj_1/evaluations');
  });
});
