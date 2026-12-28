import { TestBed } from '@angular/core/testing';
import { Account } from '../core/account';
import { me, Screen, TENANT } from '../../testing';
import { RequestPage } from './request';

const attempt = {
  outcome: 'completed',
  basis: 'provider_reported',
  uncertain: false,
  corrected: false,
  input_tokens: 25,
  output_tokens: 110,
  estimated_input_tokens: 40,
  estimated_output_tokens: 1024,
  cost_micro_usd: 1250,
  price_version: 3,
  occurred_at: '2026-12-24T14:06:00Z',
};

async function open(id?: string) {
  const screen = await Screen.open(RequestPage, { tenant: 'ten_1', id });
  void TestBed.inject(Account).load();
  await screen.answer('/me', me('tenant_viewer'));
  await screen.answer('/tenants/ten_1', TENANT);
  return screen;
}

describe('RequestPage', () => {
  it('shows what each attempt cost, and which one is not in the ledger', async () => {
    const screen = await open('req_1');
    await screen.answer('/tenants/ten_1/requests/req_1', {
      request_id: 'req_1',
      project_id: 'prj_1',
      api_key_id: 'key_1',
      alias: 'chat',
      policy_version: 7,
      trace_id: 'b'.repeat(32),
      cost_micro_usd: 1250,
      attempts: [{ ...attempt, attempt_no: 2, deployment_id: 'd_2' }],
    });
    expect(screen.text).toContain('$0.00125');
    expect(screen.text).toContain('Attempt 1');
    expect(screen.text).toContain('Not in the ledger. The trace has the reason.');
    expect(screen.text).toContain('d_2');
    expect(screen.text).toContain('b'.repeat(32));
  });

  it('does not claim more than the ledger knows', async () => {
    const screen = await open('req_2');
    await screen.answer('/tenants/ten_1/requests/req_2', {}, 404);
    expect(screen.text).toContain('Nothing was charged, it is not recorded yet, or there is no such request');
  });

  it('asks for an ID first', async () => {
    const screen = await open();
    screen.server.expectNone(() => true);
    expect(screen.field('Request ID').value).toBe('');
  });

  it('says when no trace ID is recorded for a missing attempt', async () => {
    const screen = await open('req_3');
    await screen.answer('/tenants/ten_1/requests/req_3', {
      request_id: 'req_3',
      project_id: 'prj_1',
      api_key_id: 'key_1',
      alias: 'chat',
      policy_version: 7,
      trace_id: null,
      cost_micro_usd: 1250,
      attempts: [{ ...attempt, attempt_no: 2, deployment_id: 'd_2' }],
    });
    expect(screen.text).toContain('Not in the ledger. No trace ID is recorded for this request.');
    expect(screen.text).not.toContain('The trace has the reason');
  });

  it('shows when an attempt cost was corrected or is uncertain', async () => {
    const screen = await open('req_4');
    await screen.answer('/tenants/ten_1/requests/req_4', {
      request_id: 'req_4',
      project_id: 'prj_1',
      api_key_id: 'key_1',
      alias: 'chat',
      policy_version: 7,
      trace_id: 'b'.repeat(32),
      cost_micro_usd: 2500,
      attempts: [
        { ...attempt, attempt_no: 1, deployment_id: 'd_1', basis: 'reconciled', corrected: true },
        { ...attempt, attempt_no: 2, deployment_id: 'd_2', basis: 'estimated', uncertain: true },
      ],
    });
    expect(screen.text).toContain('Cost was corrected');
    expect(screen.text).toContain('Uncertain, charged with its estimate');
  });

  it('shows prompt ID and prompt version when present, and omits them when absent', async () => {
    const screen = await open('req_5');
    await screen.answer('/tenants/ten_1/requests/req_5', {
      request_id: 'req_5',
      project_id: 'prj_1',
      api_key_id: 'key_1',
      alias: 'chat',
      policy_version: 7,
      trace_id: null,
      prompt_id: 'prm_42',
      prompt_version: 3,
      cost_micro_usd: 1250,
      attempts: [{ ...attempt, attempt_no: 1, deployment_id: 'd_1' }],
    });
    expect(screen.text).toContain('Prompt');
    expect(screen.text).toContain('prm_42');
    expect(screen.text).toContain('Prompt version');
    expect(screen.text).toContain('3');

    screen.fixture.componentRef.setInput('id', 'req_6');
    await screen.answer('/tenants/ten_1/requests/req_6', {
      request_id: 'req_6',
      project_id: 'prj_1',
      api_key_id: 'key_1',
      alias: 'chat',
      policy_version: 7,
      trace_id: null,
      prompt_id: null,
      prompt_version: null,
      cost_micro_usd: 1250,
      attempts: [{ ...attempt, attempt_no: 1, deployment_id: 'd_1' }],
    });
    expect(screen.text).not.toContain('Prompt version');
  });
});
