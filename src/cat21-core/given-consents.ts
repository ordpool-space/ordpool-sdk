import { consentsStillAsked, LAPSED, type AssetConsent, type AssetConsentRequest } from './asset-consent.js';

/** Whether a confirmation has ended with its request, while another request is open (`consentsStillAsked`). */
const hasLapsed = (given: ReadonlyArray<AssetConsent>): boolean => given.some(({ token }) => token === LAPSED.token);

/**
 * The confirmations of one form: what the person ticked, for as long as the
 * request it was given for is on screen.
 *
 * After a click that was refused because the contents had changed, the form
 * says so above the new list. A page clears its checkbox for that list, which
 * withdraws every confirmation, and the sentence would go with them. So `LAPSED`
 * alone stays, which confirms nothing: the sentence is there until the person
 * confirms something or changes the form.
 */
export class GivenConsents {
  private consents: ReadonlyArray<AssetConsent> = [];
  private isRefused = false;

  get given(): ReadonlyArray<AssetConsent> {
    return this.consents;
  }

  /** The ticked checkboxes. `true` when one of them is new. */
  set(consents: ReadonlyArray<AssetConsent>): boolean {
    const isNew = consents.some(({ token }) => !this.consents.some((c) => c.token === token));
    if (consents.length > 0) this.isRefused = false;
    this.consents = this.isRefused ? [LAPSED] : [...consents];
    return isNew;
  }

  /** The requests on screen from now on. */
  asked(requests: ReadonlyArray<Pick<AssetConsentRequest, 'token'>>): void {
    this.consents = consentsStillAsked(this.consents, requests);
    this.isRefused = this.isRefused && hasLapsed(this.consents);
  }

  /** A click was refused, and the requests on screen are those of the refusal. */
  refused(): void {
    this.isRefused = hasLapsed(this.consents);
  }

  /** The person changed something else in the form: what is asked now belongs to that. */
  inputChanged(): void {
    if (this.isRefused) this.consents = [];
    this.isRefused = false;
  }
}
