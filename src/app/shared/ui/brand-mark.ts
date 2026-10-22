import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * Threshold SQL symbol ("broken jamb", D017), drawn on an 8×8 pixel grid so it stays
 * crisp at 16/24/32/48 px. Source of truth: dev/design/build_logo.py.
 */
@Component({
  selector: 'app-brand-mark',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  template: `<svg
    viewBox="0 0 48 48"
    [attr.width]="size()"
    [attr.height]="size()"
    fill="currentColor"
  >
    <path d="M6 6L36 6L36 24L30 24L30 12L12 12L12 48L6 48ZM36 24L42 24L42 48L36 48Z" />
  </svg>`,
  styles: `
    :host {
      display: inline-flex;
      flex: none;
      color: var(--accent);
    }
  `,
})
export class BrandMark {
  /** Use multiples of 8 px (16, 24, 32, 48) to keep the grid on whole pixels. */
  readonly size = input(24);
}
