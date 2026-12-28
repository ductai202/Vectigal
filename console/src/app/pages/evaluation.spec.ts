import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { EvaluationPage } from './evaluation';

const EVAL_PATH = '/tenants/ten_1/projects/prj_1/evaluations/evl_1';
const HASH_A = 'a'.repeat(64);

const EVAL_VIEW: {
  id: string;
  project_id: string;
  test_set_name: string;
  test_set_sha256: string;
  model: string;
  prompt_id: string | null;
  prompt_environment: string | null;
  prompt_version: number | null;
  repeat: number;
  incomplete: boolean;
  stop_reason: string | null;
  total_cases: number;
  passed_cases: number;
  failed_cases: number;
  error_cases: number;
  total_requests: number;
  median_latency_ms: number;
  cost_micro_usd: number;
  cost_requests_found: number;
  started_at: string;
  finished_at: string;
  uploader_issuer: string;
  uploader_subject: string;
  created_at: string;
  cases: {
    id: string;
    status: string;
    passed_runs: number;
    failed_runs: number;
    error_runs: number;
    median_latency_ms: number;
    runs: {
      attempt: number;
      status: string;
      latency_ms: number;
      request_id: string | null;
      error_code?: string | null;
      checks: { kind: string; passed: boolean; detail: string | null }[];
    }[];
  }[];
} = {
  id: 'evl_1',
  project_id: 'prj_1',
  test_set_name: 'router-questions',
  test_set_sha256: HASH_A,
  model: 'chat-default',
  prompt_id: 'prm_1',
  prompt_environment: 'production',
  prompt_version: 7,
  repeat: 2,
  incomplete: true,
  stop_reason: 'max_errors_reached',
  total_cases: 3,
  passed_cases: 1,
  failed_cases: 1,
  error_cases: 1,
  total_requests: 6,
  median_latency_ms: 1450,
  cost_micro_usd: 18_400,
  cost_requests_found: 5,
  started_at: '2026-12-26T09:00:00Z',
  finished_at: '2026-12-26T09:03:00Z',
  uploader_issuer: 'https://idp.test',
  uploader_subject: 'lan',
  created_at: '2026-12-26T09:04:00Z',
  cases: [
    {
      id: 'greeting-only',
      status: 'passed',
      passed_runs: 2,
      failed_runs: 0,
      error_runs: 0,
      median_latency_ms: 900,
      runs: [
        {
          attempt: 1,
          status: 'passed',
          latency_ms: 850,
          request_id: 'req_pass_1',
          checks: [{ kind: 'max_latency_ms', passed: true, detail: null }],
        },
        {
          attempt: 2,
          status: 'passed',
          latency_ms: 950,
          request_id: 'req_pass_2',
          checks: [{ kind: 'max_latency_ms', passed: true, detail: null }],
        },
      ],
    },
    {
      id: 'refund-after-60-days',
      status: 'failed',
      passed_runs: 0,
      failed_runs: 2,
      error_runs: 0,
      median_latency_ms: 1500,
      runs: [
        {
          attempt: 1,
          status: 'failed',
          latency_ms: 1500,
          request_id: 'req_fail_1',
          checks: [{ kind: 'not_contains', passed: false, detail: 'Matched forbidden substring' }],
        },
        {
          attempt: 2,
          status: 'failed',
          latency_ms: 1500,
          request_id: null,
          checks: [{ kind: 'not_contains', passed: false, detail: 'Matched forbidden substring' }],
        },
      ],
    },
    {
      id: 'timeout-case',
      status: 'error',
      passed_runs: 0,
      failed_runs: 0,
      error_runs: 2,
      median_latency_ms: 5000,
      runs: [
        {
          attempt: 1,
          status: 'error',
          latency_ms: 5000,
          request_id: null,
          error_code: 'gateway_timeout',
          checks: [],
        },
        {
          attempt: 2,
          status: 'error',
          latency_ms: 5000,
          request_id: null,
          error_code: 'gateway_timeout',
          checks: [],
        },
      ],
    },
  ],
};

const SIBLING_SUMMARY = {
  id: 'evl_2',
  project_id: 'prj_1',
  test_set_name: 'router-questions',
  test_set_sha256: HASH_A,
  model: 'chat-default',
  prompt_id: 'prm_1',
  prompt_environment: 'staging',
  prompt_version: 8,
  repeat: 2,
  incomplete: false,
  stop_reason: null,
  total_cases: 3,
  passed_cases: 3,
  failed_cases: 0,
  error_cases: 0,
  total_requests: 6,
  median_latency_ms: 1100,
  cost_micro_usd: 15_000,
  cost_requests_found: 6,
  started_at: '2026-12-27T09:00:00Z',
  finished_at: '2026-12-27T09:02:00Z',
  uploader_issuer: 'https://idp.test',
  uploader_subject: 'minh',
  created_at: '2026-12-27T09:03:00Z',
};

async function open(evalData = EVAL_VIEW, siblings = [EVAL_VIEW, SIBLING_SUMMARY]) {
  const screen = await Screen.open(EvaluationPage, {
    tenant: 'ten_1',
    project: 'prj_1',
    evaluation: evalData.id,
  });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me('tenant_viewer'));
  await screen.answer('/tenants/ten_1', TENANT);
  await screen.answer(EVAL_PATH, evalData);
  await screen.answer(`/tenants/ten_1/projects/prj_1/evaluations?test_set_sha256=${evalData.test_set_sha256}`, {
    items: siblings,
    next_cursor: null,
  });
  return screen;
}

describe('EvaluationPage', () => {
  it('shows summary facts, incomplete banner with stop_reason, ledger cost, and per-case table with request links', async () => {
    const screen = await open();

    expect(screen.text).toContain('router-questions');
    expect(screen.text).toContain('chat-default');
    expect(screen.text).toContain('prm_1');
    expect(screen.text).toContain('max_errors_reached');
    expect(screen.text).toContain('$0.0184');
    expect(screen.text).toContain('5 of 6 requests found');
    expect(screen.text).toContain('1,450 ms');

    // Incomplete banner
    expect(document.querySelector('[data-testid="incomplete-banner"]')?.textContent).toContain('max_errors_reached');

    // Per-case table rows, checks, error styling, and request links
    expect(screen.text).toContain('greeting-only');
    expect(screen.text).toContain('refund-after-60-days');
    expect(screen.text).toContain('timeout-case');
    expect(screen.text).toContain('Matched forbidden substring');
    expect(screen.text).toContain('gateway_timeout');

    const errorBadges = document.querySelectorAll('[data-testid="cases-table"] .tag.error');
    expect(errorBadges.length).toBeGreaterThanOrEqual(2); // Error status + error runs / code

    const reqLink = [...document.querySelectorAll<HTMLAnchorElement>('[data-testid="cases-table"] a')].find(
      (a) => a.textContent!.trim() === 'req_pass_1',
    );
    expect(reqLink).toBeDefined();
    expect(reqLink!.getAttribute('href')).toBe('/tenants/ten_1/requests/req_pass_1');

    // prm_ ID links directly to the prompt detail screen
    const promptLink = [...document.querySelectorAll<HTMLAnchorElement>('.road a')].find(
      (a) => a.textContent!.trim() === 'prm_1',
    );
    expect(promptLink).toBeDefined();
    expect(promptLink!.getAttribute('href')).toBe('/tenants/ten_1/projects/prj_1/prompts/prm_1');
  });

  it('links prompt names (non-prm_ identifiers) to the project prompts list instead of a broken prompt ID route', async () => {
    const screen = await open({ ...EVAL_VIEW, prompt_id: 'support-reply' }, [EVAL_VIEW]);
    expect(screen.text).toContain('support-reply');

    const promptLink = [...document.querySelectorAll<HTMLAnchorElement>('.road a')].find(
      (a) => a.textContent!.trim() === 'support-reply',
    );
    expect(promptLink).toBeDefined();
    expect(promptLink!.getAttribute('href')).toBe('/tenants/ten_1/projects/prj_1/prompts');
  });

  it('shows Compare with control when another run shares the same test_set_sha256', async () => {
    const screen = await open();
    const compareBtn = document.querySelector<HTMLAnchorElement>('[data-testid="compare-with-button"]');
    expect(compareBtn).not.toBeNull();
    expect(compareBtn!.getAttribute('href')).toBe('/tenants/ten_1/projects/prj_1/evaluations/evl_1/compare/evl_2');
  });

  it('hides incomplete banner and Compare with control when run is complete and has no siblings', async () => {
    const screen = await open({ ...EVAL_VIEW, incomplete: false, stop_reason: null }, [EVAL_VIEW]);
    expect(document.querySelector('[data-testid="incomplete-banner"]')).toBeNull();
    expect(document.querySelector('[data-testid="compare-with-control"]')).toBeNull();
  });
});
