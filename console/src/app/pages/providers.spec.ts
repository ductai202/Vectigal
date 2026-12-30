import { TestBed } from '@angular/core/testing';
import { Schema } from '../api/api';
import { Screen } from '../../testing';
import { ProvidersPage } from './providers';

const SAMPLE_OVERVIEW: Schema['ProviderOverview'] = {
  policy_version: 47,
  draft_etag: '"draft-47"',
  summary: {
    usable_deployments: 5,
    total_deployments: 7,
    needs_attention: 2,
    out_of_funds: 1,
    rate_limited: 1,
    paused: 0,
    total_remaining_micro_usd: 42_180_000,
    month_tokens_used: 18_600_000,
    free_tokens_share_percent: 64.2,
    gateways_reporting: 2,
  },
  accounts: [
    {
      id: 'prv_or_free',
      name: 'OpenRouter Free Pool',
      provider: 'openrouter',
      credential_ref: 'openrouter_free',
      billing_mode: 'free',
      enabled: true,
      low_balance_threshold_micro_usd: null,
      monthly_token_quota: null,
      funded_micro_usd: 0,
      ledger_spent_micro_usd: 0,
      remaining_micro_usd: 0,
      external_remaining_micro_usd: null,
      external_limit_micro_usd: null,
      external_synced_at: null,
      month_tokens: 7_400_000,
      cached_tokens: 0,
      deployments_count: 2,
      live_status: 'usable',
      remaining_requests: 18,
      limit_requests: 20,
      remaining_tokens: null,
      limit_tokens: null,
      reset_requests: null,
      reset_tokens: null,
      last_seen_at: '2026-12-30T06:20:00Z',
      notes: null,
      row_version: 1,
      updated_at: '2026-12-30T06:20:00Z',
    },
    {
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
    {
      id: 'prv_groq',
      name: 'Groq Fast',
      provider: 'openai_compatible',
      credential_ref: 'groq',
      billing_mode: 'free',
      enabled: true,
      low_balance_threshold_micro_usd: null,
      monthly_token_quota: null,
      funded_micro_usd: 0,
      ledger_spent_micro_usd: 0,
      remaining_micro_usd: 0,
      external_remaining_micro_usd: null,
      external_limit_micro_usd: null,
      external_synced_at: null,
      month_tokens: 2_800_000,
      cached_tokens: 0,
      deployments_count: 1,
      live_status: 'rate_limited',
      remaining_requests: null,
      limit_requests: null,
      remaining_tokens: 120,
      limit_tokens: 6000,
      reset_requests: null,
      reset_tokens: null,
      last_seen_at: '2026-12-30T06:22:00Z',
      notes: null,
      row_version: 2,
      updated_at: '2026-12-30T06:22:00Z',
    },
    {
      id: 'prv_ollama',
      name: 'Ollama Local GPU',
      provider: 'openai_compatible',
      credential_ref: null,
      billing_mode: 'free',
      enabled: true,
      low_balance_threshold_micro_usd: null,
      monthly_token_quota: null,
      funded_micro_usd: 0,
      ledger_spent_micro_usd: 0,
      remaining_micro_usd: 0,
      external_remaining_micro_usd: null,
      external_limit_micro_usd: null,
      external_synced_at: null,
      month_tokens: 200_000,
      cached_tokens: 0,
      deployments_count: 1,
      live_status: 'usable',
      remaining_requests: null,
      limit_requests: null,
      remaining_tokens: null,
      limit_tokens: null,
      reset_requests: null,
      reset_tokens: null,
      last_seen_at: null,
      notes: null,
      row_version: 1,
      updated_at: '2026-12-30T06:00:00Z',
    },
  ],
  unlinked_credential_refs: ['anthropic_backup'],
  aliases: [
    {
      name: 'chat-default',
      strategy: 'priority',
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
        {
          id: 'd_gemini_flash',
          provider: 'gemini',
          upstream_model: 'gemini-2.5-flash',
          region: 'us',
          retention: 'zero',
          priority: 2,
          enabled: true,
          input_micro_usd_per_mtok: 150_000,
          output_micro_usd_per_mtok: 600_000,
          live_status: 'usable',
          remaining_requests: 980,
          remaining_tokens: null,
          account_id: 'prv_gemini',
          account_name: 'Google Gemini Studio',
          remaining_micro_usd: 23_760_000,
        },
      ],
    },
  ],
};

describe('ProvidersPage', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('renders KPI summary facts, account statuses, free/local labels, and unlinked credential refs', async () => {
    const screen = await Screen.open(ProvidersPage);
    await screen.answer('/providers/overview', SAMPLE_OVERVIEW);

    expect(screen.text).toContain('5 of 7');
    expect(screen.text).toContain('1 out of funds · 1 rate limited');
    expect(screen.text).toContain('$42.18');
    expect(screen.text).toContain('18.6M');
    expect(screen.text).toContain('64% served by free/local models');

    const table = screen.fixture.nativeElement.querySelector('[data-testid="providers-table"]') as HTMLElement;
    expect(table.textContent).toContain('OpenRouter Free Pool');
    expect(table.textContent).toContain('Free tier');
    expect(table.textContent).toContain('Local ($0.00)');
    expect(table.textContent).toContain('Out of funds (402)');
    expect(table.textContent).toContain('Rate limited (429)');
    expect(table.textContent).toContain('18 / 20 RPM left');
    expect(table.textContent).toContain('120 / 6,000 TPM left');

    const unlinked = screen.fixture.nativeElement.querySelector('[data-testid="unlinked-refs"]') as HTMLElement;
    expect(unlinked.textContent).toContain('anthropic_backup');
  });

  it('pre-fills Add Provider dialog from an unlinked credential ref and creates an account', async () => {
    const screen = await Screen.open(ProvidersPage);
    await screen.answer('/providers/overview', SAMPLE_OVERVIEW);

    const btn = screen.fixture.nativeElement.querySelector(
      '[data-testid="unlinked-anthropic_backup"]',
    ) as HTMLButtonElement;
    btn.click();
    await screen.settle();

    const refInput = screen.fixture.nativeElement.querySelector(
      '[data-testid="add-credential-ref"]',
    ) as HTMLInputElement;
    expect(refInput.value).toBe('anthropic_backup');

    const deepseekPreset = screen.fixture.nativeElement.querySelector(
      '[data-testid="preset-deepseek"]',
    ) as HTMLButtonElement;
    deepseekPreset.click();
    await screen.settle();

    const nameInput = screen.fixture.nativeElement.querySelector('[data-testid="add-name"]') as HTMLInputElement;
    expect(nameInput.value).toBe('DeepSeek Main');
    const protoSelect = screen.fixture.nativeElement.querySelector('[data-testid="add-protocol"]') as HTMLSelectElement;
    expect(protoSelect.value).toBe('openai_compatible');
    const protocolValues = Array.from(protoSelect.options).map((o) => o.value);
    expect(protocolValues).toContain('openai');
    expect(protocolValues).toContain('anthropic');

    const submit = screen.fixture.nativeElement.querySelector('[data-testid="add-submit"]') as HTMLButtonElement;
    submit.click();
    const req = await screen.answer('/providers', SAMPLE_OVERVIEW.accounts[0], 201);
    expect(req.method).toBe('POST');
    expect(req.body).toEqual({
      name: 'DeepSeek Main',
      provider: 'openai_compatible',
      credential_ref: 'deepseek',
      billing_mode: 'tracked_ledger',
      enabled: true,
      low_balance_threshold_micro_usd: null,
      monthly_token_quota: null,
      notes: null,
    });
    await screen.answer('/providers/overview', SAMPLE_OVERVIEW);
    expect(screen.text).toContain('Open Models and routing');
  });

  it('converts USD to integer micro-USD when recording a top-up', async () => {
    const screen = await Screen.open(ProvidersPage);
    await screen.answer('/providers/overview', SAMPLE_OVERVIEW);

    const topUpBtn = screen.fixture.nativeElement.querySelector(
      '[data-testid="topup-prv_or_paid"]',
    ) as HTMLButtonElement;
    topUpBtn.click();
    await screen.settle();

    const amtInput = screen.fixture.nativeElement.querySelector('[data-testid="topup-amount"]') as HTMLInputElement;
    amtInput.value = '15.50';
    amtInput.dispatchEvent(new Event('input'));
    const noteInput = screen.fixture.nativeElement.querySelector('[data-testid="topup-note"]') as HTMLInputElement;
    noteInput.value = 'December card';
    noteInput.dispatchEvent(new Event('input'));
    await screen.settle();

    const submit = screen.fixture.nativeElement.querySelector('[data-testid="topup-submit"]') as HTMLButtonElement;
    submit.click();
    const req = await screen.answer(
      '/providers/prv_or_paid/credits',
      {
        id: 'crd_1',
        account_id: 'prv_or_paid',
        entry_type: 'top_up',
        amount_micro_usd: 15_500_000,
        note: 'December card',
        author_issuer: 'https://idp.test',
        author_subject: 'admin',
        created_at: '2026-12-30T06:30:00Z',
      },
      201,
    );
    expect(req.method).toBe('POST');
    expect(req.body).toEqual({
      entry_type: 'top_up',
      amount_micro_usd: 15_500_000,
      note: 'December card',
    });
    await screen.answer('/providers/overview', SAMPLE_OVERVIEW);
  });

  it('sends If-Match on pause/resume and handles 412 conflict cleanly', async () => {
    const screen = await Screen.open(ProvidersPage);
    await screen.answer('/providers/overview', SAMPLE_OVERVIEW);

    const pauseBtn = screen.fixture.nativeElement.querySelector(
      '[data-testid="toggle-prv_or_paid"]',
    ) as HTMLButtonElement;
    pauseBtn.click();
    const req = await screen.answer('/providers/prv_or_paid', { detail: 'stale' }, 412);
    expect(req.method).toBe('PATCH');
    expect(req.headers.get('If-Match')).toBe('"3"');
    expect(req.body).toEqual({ enabled: false });

    await screen.answer('/providers/overview', SAMPLE_OVERVIEW);
    expect(screen.text).toContain('Somebody changed it after you opened it.');
  });

  it('rotates an alias primary deployment via confirmation dialog with If-Match draft_etag', async () => {
    const screen = await Screen.open(ProvidersPage);
    await screen.answer('/providers/overview', SAMPLE_OVERVIEW);

    const makeP1 = screen.fixture.nativeElement.querySelector(
      '[data-testid="make-p1-chat-default-d_gemini_flash"]',
    ) as HTMLButtonElement;
    makeP1.click();
    await screen.settle();

    expect(screen.text).toContain('Rotate chat-default to gemini-2.5-flash?');
    expect(screen.text).toContain('Publish version 48');

    const confirm = screen.fixture.nativeElement.querySelector('[data-testid="rotate-confirm"]') as HTMLButtonElement;
    confirm.click();
    const req = await screen.answer('/providers/rotate', { version: 48 }, 201);
    expect(req.method).toBe('POST');
    expect(req.headers.get('If-Match')).toBe('"draft-47"');
    expect(req.body).toEqual({
      alias: 'chat-default',
      priorities: [
        { id: 'd_gemini_flash', priority: 1 },
        { id: 'd_or_claude_sonnet', priority: 2 },
      ],
    });
    await screen.answer('/providers/overview', SAMPLE_OVERVIEW);
    expect(screen.text).toContain('Published policy version 48.');
  });

  it('reloads overview on 412 conflict during rotation', async () => {
    const screen = await Screen.open(ProvidersPage);
    await screen.answer('/providers/overview', SAMPLE_OVERVIEW);

    const makeP1 = screen.fixture.nativeElement.querySelector(
      '[data-testid="make-p1-chat-default-d_gemini_flash"]',
    ) as HTMLButtonElement;
    makeP1.click();
    await screen.settle();

    const confirm = screen.fixture.nativeElement.querySelector('[data-testid="rotate-confirm"]') as HTMLButtonElement;
    confirm.click();
    await screen.answer('/providers/rotate', { detail: 'conflict' }, 412);
    await screen.answer('/providers/overview', SAMPLE_OVERVIEW);
    expect(screen.text).toContain('The routing draft or active policy changed since you loaded this page.');
  });

  it('uses external_limit_micro_usd as credit meter denominator for external_synced accounts', async () => {
    const syncedOverview: Schema['ProviderOverview'] = {
      ...SAMPLE_OVERVIEW,
      accounts: [
        {
          ...SAMPLE_OVERVIEW.accounts[1],
          id: 'prv_synced',
          name: 'DeepSeek Synced',
          billing_mode: 'external_synced',
          funded_micro_usd: 0,
          ledger_spent_micro_usd: 0,
          remaining_micro_usd: 10_000_000,
          external_remaining_micro_usd: 10_000_000,
          external_limit_micro_usd: 40_000_000,
          live_status: 'usable',
        },
      ],
    };
    const screen = await Screen.open(ProvidersPage);
    await screen.answer('/providers/overview', syncedOverview);

    const table = screen.fixture.nativeElement.querySelector('[data-testid="providers-table"]') as HTMLElement;
    expect(table.textContent).toContain('$10.00');
    expect(table.textContent).toContain('of $40.00');
    const meterFill = table.querySelector('.prov-meter > span') as HTMLElement;
    expect(meterFill.style.width).toBe('25%');
  });
});
