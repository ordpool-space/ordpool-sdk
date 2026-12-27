/**
 * @test-kind unit
 * Real:   GivenConsents, consentsStillAsked, consentStaleOf.
 * Faked:  the requests, as bare tokens.
 * Proves: a cleared checkbox takes back every confirmation, also after a refused click; only the reason why it is
 *         empty stays, until something is confirmed or the form changes.
 */
import { consentStaleOf } from './asset-consent';
import { GivenConsents } from './given-consents';

const A = { token: 'a' };
const A_NOW = { token: 'a-now' };
const B = { token: 'b' };

/** Both confirmed, then a click refused because the first one had changed. */
function refused(): GivenConsents {
  const consents = new GivenConsents();
  consents.asked([A, B]);
  consents.set([A, B]);
  consents.asked([A_NOW, B]);
  consents.refused();
  return consents;
}
const tokens = (consents: GivenConsents) => consents.given.map(({ token }) => token);

describe('GivenConsents', () => {
  it('a cleared checkbox after a refusal takes back the confirmation that still fits, and keeps the reason', () => {
    const consents = refused();
    expect(tokens(consents)).toContain('b');
    consents.set([]);
    expect(tokens(consents)).toEqual(['']);
    consents.asked([B]);
    expect(tokens(consents)).toEqual(['']);
    expect(consentStaleOf([B], consents.given)).not.toBeNull();
  });

  it('a new confirmation or a change of the form ends the reason', () => {
    const confirmed = refused();
    confirmed.set([A_NOW, B]);
    confirmed.set([]);
    expect(tokens(confirmed)).toEqual([]);
    const changed = refused();
    changed.set([]);
    changed.inputChanged();
    expect(tokens(changed)).toEqual([]);
  });

  it('without a refusal, a cleared checkbox leaves nothing', () => {
    const consents = new GivenConsents();
    consents.asked([A]);
    expect(consents.set([A])).toBe(true);
    expect(consents.set([A])).toBe(false);
    consents.set([]);
    expect(tokens(consents)).toEqual([]);
  });
});
