import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { EvaluationsPage } from './evaluations';

const PROJECT = '/tenants/ten_1/projects/prj_1';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

const RUN_1 = {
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
  failed_cases: 3,
  error_cases: 1,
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

const RUN_2 = {
  ...RUN_1,
  id: 'evl_2',
  prompt_version: 8,
  incomplete: true,
  stop_reason: 'budget_exceeded',
  passed_cases: 47,
  failed_cases: 3,
  error_cases: 0,
  median_latency_ms: 1700,
  cost_micro_usd: 260_000,
  cost_requests_found: 50,
  uploader_subject: 'minh',
  created_at: '2026-12-27T10:00:00Z',
};

const VALID_PAYLOAD = {
  schema_version: 1,
  test_set_name: 'router-questions',
  test_set_sha256: HASH_A,
  model: 'chat-default',
  repeat: 1,
  started_at: '2026-12-28T00:00:00Z',
  finished_at: '2026-12-28T00:01:00Z',
  cases: [
    {
      id: 'case-1',
      status: 'passed',
      runs: [{ attempt: 1, status: 'passed', latency_ms: 420, request_id: 'req_1' }],
      passed_runs: 1,
      failed_runs: 0,
      error_runs: 0,
      median_latency_ms: 420,
    },
  ],
  incomplete: false,
};

async function open(role: 'tenant_viewer' | 'tenant_admin', items = [RUN_2, RUN_1]) {
  const screen = await Screen.open(EvaluationsPage, { tenant: 'ten_1', project: 'prj_1' });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me(role));
  await screen.answer('/tenants/ten_1', TENANT);
  await screen.answer(PROJECT, {
    id: 'prj_1',
    name: 'Support assistant',
    status: 'active',
    created_at: '2026-12-01T00:00:00Z',
  });
  await screen.answer(PROJECT + '/evaluations', {
    items,
    next_cursor: null,
  });
  return screen;
}

describe('EvaluationsPage', () => {
  it('lists runs with counts, distinct error badge, ledger cost, latency, uploader, and incomplete tag', async () => {
    const screen = await open('tenant_admin');
    expect(screen.text).toContain('Support assistant');
    expect(screen.text).toContain('router-questions');
    expect(screen.text).toContain('aaaaaaaa');
    expect(screen.text).toContain('chat-default');
    expect(screen.text).toContain('46 passed');
    expect(screen.text).toContain('3 failed');
    expect(screen.text).toContain('1 error');
    expect(screen.text).toContain('Incomplete');
    expect(screen.text).toContain('$0.305');
    expect(screen.text).toContain('49/50 requests');
    expect(screen.text).toContain('1,900 ms');
    expect(screen.text).toContain('You');
    expect(screen.text).toContain('minh');

    const errorTags = document.querySelectorAll('.tag.error');
    expect(errorTags.length).toBe(1);
    expect(errorTags[0].textContent!.trim()).toBe('1 error');
  });

  it('hides Upload result from a viewer', async () => {
    const screen = await open('tenant_viewer');
    expect(screen.text).toContain('router-questions');
    expect(screen.button('Upload result')).toBeUndefined();
    expect(document.querySelector('[data-testid="upload-evaluation"]')).toBeNull();
  });

  it('compares two runs sharing the same test_set_sha256', async () => {
    const screen = await open('tenant_admin');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    const btn = document.querySelector<HTMLButtonElement>('[data-testid="compare-runs"]')!;
    expect(btn.disabled).toBe(false);
    btn.click();
    await screen.settle();

    expect(navigate).toHaveBeenCalledWith([
      '/tenants',
      'ten_1',
      'projects',
      'prj_1',
      'evaluations',
      'evl_1',
      'compare',
      'evl_2',
    ]);
  });

  it('disables compare and warns when fewer than 2 runs share a hash', async () => {
    const otherHashRun = { ...RUN_2, id: 'evl_b', test_set_sha256: HASH_B };
    const screen = await open('tenant_admin', [RUN_1, otherHashRun]);

    expect(screen.text).toContain('Upload at least two runs of the same test set');
    const btn = document.querySelector<HTMLButtonElement>('[data-testid="compare-runs"]')!;
    expect(btn.disabled).toBe(true);
  });

  it('validates JSON and 1 MiB limit client-side before POSTing', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Upload result');

    // Empty submission
    document.querySelector<HTMLButtonElement>('[data-testid="upload-submit"]')!.click();
    await screen.settle();
    expect(screen.text).toContain('Choose a JSON file or paste evaluation result JSON.');
    screen.server.expectNone((r) => r.method === 'POST');

    // Invalid JSON
    const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="upload-json-input"]')!;
    textarea.value = '{not valid json';
    textarea.dispatchEvent(new Event('input'));
    await screen.settle();
    document.querySelector<HTMLButtonElement>('[data-testid="upload-submit"]')!.click();
    await screen.settle();
    expect(screen.text).toContain('This is not a valid JSON object.');
    screen.server.expectNone((r) => r.method === 'POST');

    // Over 1 MiB payload
    textarea.value = JSON.stringify({ big: 'x'.repeat(1_048_600) });
    textarea.dispatchEvent(new Event('input'));
    await screen.settle();
    document.querySelector<HTMLButtonElement>('[data-testid="upload-submit"]')!.click();
    await screen.settle();
    expect(screen.text).toContain('The upload exceeds the 1 MiB limit.');
    screen.server.expectNone((r) => r.method === 'POST');
  });

  it('shows 400 ValidationProblem and 413 Payload Too Large errors clearly', async () => {
    const screen = await open('tenant_admin');
    await screen.press('Upload result');

    const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="upload-json-input"]')!;
    textarea.value = JSON.stringify(VALID_PAYLOAD);
    textarea.dispatchEvent(new Event('input'));
    await screen.settle();

    document.querySelector<HTMLButtonElement>('[data-testid="upload-submit"]')!.click();
    await screen.answer(
      PROJECT + '/evaluations',
      { errors: { test_set_sha256: ['Use 64 lowercase hexadecimal characters.'] } },
      400,
    );
    expect(screen.text).toContain('Use 64 lowercase hexadecimal characters.');
    expect(document.querySelector('dialog')).not.toBeNull();

    document.querySelector<HTMLButtonElement>('[data-testid="upload-submit"]')!.click();
    await screen.answer(PROJECT + '/evaluations', { detail: 'The evaluation upload exceeds the 1 MiB limit.' }, 413);
    expect(screen.text).toContain('The evaluation upload exceeds the 1 MiB limit.');
  });

  it('closes upload dialog and reloads list on 201 Created', async () => {
    const screen = await open('tenant_admin', [RUN_1]);
    await screen.press('Upload result');

    const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="upload-json-input"]')!;
    textarea.value = JSON.stringify(VALID_PAYLOAD);
    textarea.dispatchEvent(new Event('input'));
    await screen.settle();

    document.querySelector<HTMLButtonElement>('[data-testid="upload-submit"]')!.click();
    const postReq = await screen.answer(PROJECT + '/evaluations', { ...RUN_2, cases: VALID_PAYLOAD.cases }, 201);
    expect(postReq.method).toBe('POST');
    expect(postReq.body).toEqual(VALID_PAYLOAD);

    await screen.answer(PROJECT + '/evaluations', { items: [RUN_2, RUN_1], next_cursor: null });
    expect(document.querySelector('dialog')).toBeNull();
    expect(screen.text).toContain('minh');
  });

  it('ignores late upload responses after switching projects', async () => {
    const screen = await open('tenant_admin', [RUN_1]);
    await screen.press('Upload result');

    const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="upload-json-input"]')!;
    textarea.value = JSON.stringify(VALID_PAYLOAD);
    textarea.dispatchEvent(new Event('input'));
    await screen.settle();

    document.querySelector<HTMLButtonElement>('[data-testid="upload-submit"]')!.click();
    await screen.settle();
    const stalePost = screen.server.expectOne(
      (r) => r.method === 'POST' && r.urlWithParams.endsWith(PROJECT + '/evaluations'),
    );

    screen.fixture.componentRef.setInput('project', 'prj_2');
    await screen.settle();
    await screen.answer('/tenants/ten_1/projects/prj_2', {
      id: 'prj_2',
      name: 'Second project',
      status: 'active',
      created_at: '2026-12-02T00:00:00Z',
    });
    await screen.answer('/tenants/ten_1/projects/prj_2/evaluations', { items: [], next_cursor: null });

    // Stale POST fails late — must NOT show an error or trigger a reload on prj_2.
    stalePost.flush({ detail: 'Stale error' }, { status: 400, statusText: '400' });
    await screen.settle();
    expect(screen.text).not.toContain('Stale error');
    expect(screen.text).toContain('No evaluations yet');
    screen.server.expectNone(() => true);
  });

  it('shows empty state when project has no evaluations', async () => {
    const screen = await open('tenant_admin', []);
    expect(screen.text).toContain('No evaluations yet');
  });

  it('rejects files larger than 1 MiB in the file picker', async () => {
    const screen = await open('tenant_admin', [RUN_1]);
    await screen.press('Upload result');
    const fileInput = document.querySelector<HTMLInputElement>('[data-testid="upload-file-input"]')!;
    const bigFile = new File(['x'.repeat(1_048_577)], 'big.json', { type: 'application/json' });
    Object.defineProperty(fileInput, 'files', { value: [bigFile], configurable: true });
    fileInput.dispatchEvent(new Event('change'));
    await screen.settle();
    expect(screen.text).toContain('The upload exceeds the 1 MiB limit.');
    screen.server.expectNone((r) => r.method === 'POST');
  });

  it('ignores late file.text() completion after closing and reopening the upload dialog', async () => {
    const screen = await open('tenant_admin', [RUN_1]);
    await screen.press('Upload result');

    let resolveText!: (value: string) => void;
    const pendingText = new Promise<string>((resolve) => {
      resolveText = resolve;
    });
    const slowFile = new File(['{"stale":true}'], 'stale.json', { type: 'application/json' });
    vi.spyOn(slowFile, 'text').mockReturnValue(pendingText);

    const fileInput = document.querySelector<HTMLInputElement>('[data-testid="upload-file-input"]')!;
    Object.defineProperty(fileInput, 'files', { value: [slowFile], configurable: true });
    fileInput.dispatchEvent(new Event('change'));
    await screen.settle();

    // Close and reopen the dialog before slowFile.text() resolves.
    await screen.press('Cancel');
    expect(document.querySelector('dialog')).toBeNull();
    await screen.press('Upload result');

    resolveText('{"stale":true}');
    await pendingText;
    await screen.settle();

    const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="upload-json-input"]')!;
    expect(textarea.value).toBe('');
  });
});
