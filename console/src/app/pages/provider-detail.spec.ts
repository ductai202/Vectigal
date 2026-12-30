import { TestBed } from '@angular/core/testing';
import { Schema } from '../api/api';
import { Screen } from '../../testing';
import { ProviderDetailPage } from './provider-detail';

const SAMPLE_DETAIL: Schema['ProviderAccountDetail'] = {
  account: {
    id: 'prv_or_paid',
    name: 'OpenRouter Paid',
    provider: 'openrouter',
    credential_ref: 'openrouter_paid',
    billing_mode: 'tracked_ledger',
    enabled: true,
    low_balance_threshold_micro_usd: 5_000_000,
    monthly_token_quota: null,
    funded_micro_usd: 25_000_000,
    ledger_spent_micro_usd: 25_000_000,
    remaining_micro_usd: 0,
    external_remaining_micro_usd: 0,
    external_limit_micro_usd: 25_000_000,
    external_synced_at: '2026-12-30T06:22:00Z',
    month_tokens: 4_100_000,
    cached_tokens: 0,
    deployments_count: 1,
    live_status: 'out_of_funds',
    remaining_requests: null,
    limit_requests: null,
    remaining_tokens: null,
    limit_tokens: null,
    reset_requests: null,
    reset_tokens: null,
    last_seen_at: '2026-12-30T06:22:00Z',
    notes: null,
    row_version: 3,
    updated_at: '2026-12-30T06:22:00Z',
  },
  deployments: [
    {
      id: 'd_or_claude_sonnet',
      provider: 'openrouter',
      upstream_model: 'anthropic/claude-sonnet-4',
      region: 'us',
      retention: 'zero',
      priority: 1,
      enabled: true,
      input_micro_usd_per_mtok: 3_000_000,
      output_micro_usd_per_mtok: 15_000_000,
      live_status: 'out_of_funds',
      remaining_requests: null,
      remaining_tokens: null,
      account_id: 'prv_or_paid',
      account_name: 'OpenRouter Paid',
      remaining_micro_usd: 0,
    },
  ],
  history: [
    {
      id: 'crd_2',
      account_id: 'prv_or_paid',
      entry_type: 'balance_synced',
      amount_micro_usd: 0,
      note: 'Synced via /api/v1/auth/key',
      author_issuer: 'system',
      author_subject: 'provider-sync',
      created_at: '2026-12-30T06:22:00Z',
    },
    {
      id: 'crd_1',
      account_id: 'prv_or_paid',
      entry_type: 'top_up',
      amount_micro_usd: 15_000_000,
      note: 'December top-up',
      author_issuer: 'https://idp.test',
      author_subject: 'admin@vectigal.example',
      created_at: '2026-12-18T09:10:00Z',
    },
  ],
};

describe('ProviderDetailPage', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('renders header, 402 alert banner, credit gate lane, deployments, and append-only history', async () => {
    const screen = await Screen.open(ProviderDetailPage, { id: 'prv_or_paid' });
    await screen.answer('/providers/prv_or_paid', SAMPLE_DETAIL, 200, { ETag: '"3"' });

    expect(screen.text).toContain('OpenRouter Paid');
    expect(screen.text).toContain('HTTP 402 (Out of funds)');
    expect(screen.text).toContain('$0.00 left');
    expect(screen.text).toContain('of $25.00 funded');

    const deployments = screen.fixture.nativeElement.querySelector('[data-testid="detail-deployments"]') as HTMLElement;
    expect(deployments.textContent).toContain('d_or_claude_sonnet');
    expect(deployments.textContent).toContain('anthropic/claude-sonnet-4');

    const history = screen.fixture.nativeElement.querySelector('[data-testid="detail-history"]') as HTMLElement;
    expect(history.textContent).toContain('Balance synced');
    expect(history.textContent).toContain('provider-sync');
    expect(history.textContent).toContain('Top-up');
    expect(history.textContent).toContain('+$15.00');
  });

  it('syncs balance via POST /admin/v1/providers/{id}/balance', async () => {
    const screen = await Screen.open(ProviderDetailPage, { id: 'prv_or_paid' });
    await screen.answer('/providers/prv_or_paid', SAMPLE_DETAIL, 200, { ETag: '"3"' });

    const syncBtn = screen.fixture.nativeElement.querySelector(
      '[data-testid="detail-sync-balance"]',
    ) as HTMLButtonElement;
    syncBtn.click();
    await screen.settle();

    const rem = screen.fixture.nativeElement.querySelector('[data-testid="sync-remaining"]') as HTMLInputElement;
    rem.value = '18.42';
    rem.dispatchEvent(new Event('input'));
    const lim = screen.fixture.nativeElement.querySelector('[data-testid="sync-limit"]') as HTMLInputElement;
    lim.value = '25.00';
    lim.dispatchEvent(new Event('input'));
    const src = screen.fixture.nativeElement.querySelector('[data-testid="sync-source"]') as HTMLInputElement;
    src.value = '/api/v1/auth/key';
    src.dispatchEvent(new Event('input'));
    await screen.settle();

    const submit = screen.fixture.nativeElement.querySelector('[data-testid="sync-submit"]') as HTMLButtonElement;
    submit.click();
    const req = await screen.answer('/providers/prv_or_paid/balance', SAMPLE_DETAIL.account, 200);
    expect(req.method).toBe('POST');
    expect(req.body).toEqual({
      remaining_micro_usd: 18_420_000,
      limit_micro_usd: 25_000_000,
      source: '/api/v1/auth/key',
    });
    await screen.answer('/providers/prv_or_paid', SAMPLE_DETAIL, 200, { ETag: '"4"' });
  });

  it('pauses account using current ETag header', async () => {
    const screen = await Screen.open(ProviderDetailPage, { id: 'prv_or_paid' });
    await screen.answer('/providers/prv_or_paid', SAMPLE_DETAIL, 200, { ETag: '"3"' });

    const toggleBtn = screen.fixture.nativeElement.querySelector(
      '[data-testid="detail-toggle-account"]',
    ) as HTMLButtonElement;
    toggleBtn.click();
    const req = await screen.answer('/providers/prv_or_paid', { ...SAMPLE_DETAIL.account, enabled: false }, 200);
    expect(req.method).toBe('PATCH');
    expect(req.headers.get('If-Match')).toBe('"3"');
    expect(req.body).toEqual({ enabled: false });
    await screen.answer('/providers/prv_or_paid', SAMPLE_DETAIL, 200, { ETag: '"4"' });
  });

  it('uses external_limit_micro_usd and derives spent amount for external_synced accounts', async () => {
    const syncedDetail: Schema['ProviderAccountDetail'] = {
      ...SAMPLE_DETAIL,
      account: {
        ...SAMPLE_DETAIL.account,
        id: 'prv_synced',
        name: 'DeepSeek Synced',
        billing_mode: 'external_synced',
        funded_micro_usd: 0,
        ledger_spent_micro_usd: 0,
        remaining_micro_usd: 15_000_000,
        external_remaining_micro_usd: 15_000_000,
        external_limit_micro_usd: 50_000_000,
        live_status: 'usable',
      },
    };
    const screen = await Screen.open(ProviderDetailPage, { id: 'prv_synced' });
    await screen.answer('/providers/prv_synced', syncedDetail, 200, { ETag: '"1"' });

    const lane = screen.fixture.nativeElement.querySelector('[data-testid="credit-gate-lane"]') as HTMLElement;
    expect(lane.textContent).toContain('$15.00 left');
    expect(lane.textContent).toContain('of $50.00 funded');
    expect(lane.textContent).toContain('Spent $35.00 (synced limit: $50.00)');
    const fill = lane.querySelector('.fill') as HTMLElement;
    expect(fill.style.width).toBe('70%');
  });

  it('hides Sync balance and Record top-up buttons for free accounts', async () => {
    const freeDetail: Schema['ProviderAccountDetail'] = {
      ...SAMPLE_DETAIL,
      account: {
        ...SAMPLE_DETAIL.account,
        id: 'prv_free',
        name: 'OpenRouter Free',
        billing_mode: 'free',
        funded_micro_usd: 0,
        ledger_spent_micro_usd: 0,
        remaining_micro_usd: 0,
        external_remaining_micro_usd: null,
        external_limit_micro_usd: null,
        live_status: 'usable',
      },
    };
    const screen = await Screen.open(ProviderDetailPage, { id: 'prv_free' });
    await screen.answer('/providers/prv_free', freeDetail, 200, { ETag: '"1"' });

    expect(screen.fixture.nativeElement.querySelector('[data-testid="detail-sync-balance"]')).toBeNull();
    expect(screen.fixture.nativeElement.querySelector('[data-testid="detail-record-topup"]')).toBeNull();
    expect(screen.fixture.nativeElement.querySelector('[data-testid="detail-toggle-account"]')).not.toBeNull();
  });
});
