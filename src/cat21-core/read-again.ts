import { WatchedTimer } from './watched-timer.js';

/** The first wait after a failed read; each further one is twice as long, up to `READ_AGAIN_MAX_MS`. */
export const READ_AGAIN_FIRST_MS = 15_000;
export const READ_AGAIN_MAX_MS = 240_000;

/**
 * Repeats a read that failed for want of a usable answer, where the form holds
 * no other way to ask again: the sentence says "Try again." and the button is
 * off, because nothing is known that could be confirmed. It reads only while
 * somebody listens and the page is visible (`WatchedTimer`).
 */
export class ReadAgain {
  private failures = 0;
  private readonly timer: WatchedTimer;

  /** `read` ends with `failed()` again, or with `stop()`. */
  constructor(read: () => void) {
    this.timer = new WatchedTimer(read);
  }

  /** The read had no usable answer: repeat it after the next wait. */
  failed(): void {
    this.timer.set(Date.now() + Math.min(READ_AGAIN_FIRST_MS * 2 ** this.failures++, READ_AGAIN_MAX_MS));
  }

  /** Nothing is left to repeat: the read answered, or the form asks for something else. */
  stop(): void {
    this.failures = 0;
    this.timer.set(null);
  }

  /** Whether anybody listens to the orchestrator. */
  setAudience(hasAudience: boolean): void {
    this.timer.setAudience(hasAudience);
  }
}
