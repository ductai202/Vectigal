import { differences } from './change-list';

describe('differences', () => {
  it('reports a row when comparing null with an empty array or empty object', () => {
    expect(differences(null, [])).toHaveLength(1);
    expect(differences([], null)).toHaveLength(1);
    expect(differences(null, {})).toHaveLength(1);
  });
});
