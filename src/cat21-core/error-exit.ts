import { NO_TX_FAILURE } from '../cat21-broadcast/tx-failure-message.js';

type ReadyAgain = typeof NO_TX_FAILURE & { state: 'ready' };
type Nothing = Record<string, never>;

/**
 * When a flow that shows a failure is ready for the next click. A page offers
 * its button only then (`awaitsClick`), so a failure without a way out would
 * lock the form until a reload.
 *
 * - A preview that could not be made: the next one that works ends it.
 * - Coins that could not be read: reading them ends it.
 * - An attempt that surely sent nothing (a fee the node refuses, say): it ends
 *   with a preview that works after the person changed something. Until then it
 *   stays on screen whatever comes in by itself: new coins, a new block, a
 *   preview that fails.
 * - An attempt stopped because a coin of it is gone: also once the coins are
 *   read again, since the next click then takes another one.
 * - An attempt whose transaction may be out: neither a change nor new coins end
 *   it. A second one could pay twice.
 */
export class ErrorExit {
  private failed: 'preview' | 'coins' | 'unsent' | 'coin-gone' | 'may-be-out' | null = null;
  private hasChanged = false;

  /** The flow starts anew: a click, a reset, another wallet. */
  clear(): void {
    this.failed = null;
  }

  /** The person changed something in the form. */
  inputChanged(): void {
    this.hasChanged = true;
  }

  /** An attempt failed. `mayBeOut`: its transaction can be on its way all the same. */
  attemptFailed({ mayBeOut, coinGone }: { mayBeOut: boolean; coinGone: boolean }): void {
    this.failed = mayBeOut ? 'may-be-out' : coinGone ? 'coin-gone' : 'unsent';
    this.hasChanged = false;
  }

  /** Whether the failure of an attempt is still the thing to show. */
  get attemptStands(): boolean {
    return this.failed === 'may-be-out' || ((this.failed === 'unsent' || this.failed === 'coin-gone') && !this.hasChanged);
  }

  /**
   * A preview failed: what to write of it, nothing while the failure of an
   * attempt stands. `canRetryAsIs` belongs to an attempt, so it ends here.
   */
  previewFailed<T extends object>(failure: T): (T & { canRetryAsIs: false }) | Nothing {
    if (this.attemptStands) return {};
    this.failed = 'preview';
    return { ...failure, canRetryAsIs: false };
  }

  /** A preview worked: what to write beside its result. */
  previewWorked(): ReadyAgain | Nothing {
    if (this.failed === null || this.failed === 'coins' || this.attemptStands) return {};
    this.failed = null;
    return { state: 'ready', ...NO_TX_FAILURE };
  }

  /** The coins are read: the state to go on with. */
  coinsRead(): ReadyAgain | { state: 'ready' | 'error' } {
    if (this.failed === 'coin-gone') this.failed = 'preview';
    if (this.attemptStands) return { state: 'error' };
    if (this.failed !== 'coins') return { state: 'ready' };
    this.failed = null;
    return { state: 'ready', ...NO_TX_FAILURE };
  }

  /** The coins could not be read: what to write of it. */
  coinsUnread<T extends object>(failure: T): { state: 'error' } | (T & { state: 'error' }) {
    if (this.attemptStands) return { state: 'error' };
    this.failed = 'coins';
    return { ...failure, state: 'error' };
  }
}
