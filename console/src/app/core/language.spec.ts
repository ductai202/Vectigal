import { TestBed } from '@angular/core/testing';
import { Language } from './language';
import { en, vi } from './texts';

describe('Language', () => {
  beforeEach(() => localStorage.clear());

  function inLanguage(language: 'en' | 'vi') {
    const service = TestBed.inject(Language);
    service.use(language);
    return service;
  }

  it('writes money without losing small costs', () => {
    const language = inLanguage('en');
    expect(language.money(2_098_720_000)).toBe('$2,098.72');
    expect(language.money(5_200)).toBe('$0.0052');
    expect(language.money(1)).toBe('$0.000001');
    expect(language.money(0)).toBe('$0.00');
    expect(language.money(-1_500_000)).toBe('-$1.50');
  });

  it('writes money and dates in Vietnamese', () => {
    const language = inLanguage('vi');
    expect(language.money(2_098_720_000).replace(/\s/g, ' ')).toBe('2.098,72 US$');
    expect(language.date('2027-03-18T00:00:00Z')).toContain('2027');
    expect(language.month('202612')).toBe('tháng 12');
  });

  it('shows dates in UTC, not in the time of the device', () => {
    expect(inLanguage('en').date('2027-03-18T00:00:00Z')).toBe('18 Mar 2027');
    expect(inLanguage('en').date('2027-03-18T23:59:00Z')).toBe('18 Mar 2027');
  });

  it('keeps the choice, and tells the browser', () => {
    inLanguage('vi');
    TestBed.tick();
    expect(document.documentElement.lang).toBe('vi');
    expect(localStorage.getItem('tollgate.language')).toBe('vi');
  });

  it('has a different text in each language, except for names', () => {
    const same: string[] = [];
    const compare = (a: object, b: object, path: string) => {
      for (const [key, value] of Object.entries(a)) {
        const other = (b as Record<string, unknown>)[key];
        if (typeof value === 'object') {
          compare(value, other as object, `${path}${key}.`);
        } else if (value === other) {
          same.push(path + key);
        }
      }
    };
    compare(en, vi, '');
    // Names of things in the API, which people also see in logs and in the documents.
    const names = [
      'limits.units.monthly_budget_micro_usd',
      'usage.groups.deployment',
      'usage.groups.prompt',
      'routing.kinds.deployment',
      'audit.trace',
      'request.prompt',
      'prompts.prompt',
      'prompts.env.production',
      'prompts.env.staging',
      'prompts.env.development',
      'prompts.roles.system',
      'prompts.roles.developer',
      'prompts.roles.user',
      'prompts.roles.assistant',
    ];
    expect(same).toEqual(['language.en', 'language.vi', ...names]);
  });

  it('uses the corrected Vietnamese texts for key UI labels and hints', () => {
    expect(vi.edit.pauseHint).toBe(
      'Sau khi tạm dừng vài giây, mọi yêu cầu sẽ bị từ chối. Các khóa dùng lại được khi bạn cho hoạt động trở lại.',
    );
    expect(vi.versions.back).toBe('Khôi phục');
    expect(vi.menu.usage).toBe('Mức sử dụng');
    expect(vi.limits.burst).toBe('Số yêu cầu dồn tối đa');
    expect(vi.usage.empty).toBe('Không có chi phí trong tháng này.');
    expect(vi.request.outcomes['shutdown']).toBe('Gateway đã tắt');
    expect(vi.prompts.rollbackTo(7)).toBe('Khôi phục phiên bản 7');
  });
});
