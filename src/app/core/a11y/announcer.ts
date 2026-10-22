import { Injectable, signal } from '@angular/core';

/**
 * Screen-reader announcements (B18, UX_SPEC §8): the shell renders one polite and one
 * assertive live region from these signals. Callers announce state changes, never
 * progress (no per-batch or per-tick updates).
 */
@Injectable({ providedIn: 'root' })
export class Announcer {
  readonly polite = signal('');
  readonly assertive = signal('');
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Announces `text`; the same text twice in a row is announced twice. */
  announce(text: string, urgency: 'polite' | 'assertive' = 'polite'): void {
    const region = urgency === 'assertive' ? this.assertive : this.polite;
    // Clearing first makes screen readers notice a repeat of the same text.
    region.set('');
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => region.set(text), 50);
  }
}
