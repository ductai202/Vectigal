import { TestBed } from '@angular/core/testing';
import { ApiError } from '../api/api';
import { Language } from './language';
import { Saving } from './saving';

describe('Saving', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('keeps the conflict message when re-reading after a 412 fails', async () => {
    const language = TestBed.inject(Language);
    const saving = new Saving(language, async () => {
      throw new ApiError(503, {}, 'unavailable');
    });

    const ok = await saving.run(async () => {
      throw new ApiError(412, {}, 'precondition failed');
    });

    expect(ok).toBe(false);
    expect(saving.changed()).toBeNull();
    expect(saving.problem()).toContain(language.texts().problem.changed);
    expect(saving.problem()).toContain(language.texts().problem.unavailable);
  });
});
