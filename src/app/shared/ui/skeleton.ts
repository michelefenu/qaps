import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * Placeholder lines while something loads (B18). Decorative only (`aria-hidden`): the
 * caller keeps a text status for assistive tech. The shimmer stops under reduced
 * motion (global rule in styles.scss).
 */
@Component({
  selector: 'app-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  template: `@for (w of widths(); track $index) {
    <span class="line" [style.width.%]="w"></span>
  }`,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
    }
    .line {
      display: block;
      height: 10px;
      border-radius: var(--radius-sm);
      background: linear-gradient(
        90deg,
        var(--surface-2) 0%,
        var(--surface-3) 50%,
        var(--surface-2) 100%
      );
      background-size: 200% 100%;
      animation: shimmer 1.4s ease-in-out infinite;
    }
    @keyframes shimmer {
      from {
        background-position: 100% 0;
      }
      to {
        background-position: -100% 0;
      }
    }
  `,
})
export class Skeleton {
  readonly lines = input(3);
  /** Varying widths so it reads as content, not a progress bar. */
  protected readonly widths = computed(() =>
    Array.from({ length: this.lines() }, (_, i) => [92, 76, 84, 60, 70][i % 5]),
  );
}
