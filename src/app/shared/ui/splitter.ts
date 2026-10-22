import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * Resize handle (`role="separator"`, WAI-ARIA window splitter). Drag with the pointer
 * or focus it and use the arrow keys (Shift = larger steps), Home and End.
 * `value` is in the caller's unit (px or a fraction); `pxPerUnit` converts drags.
 */
@Component({
  selector: 'app-splitter',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'separator',
    tabindex: '0',
    '[attr.aria-orientation]': 'orientation()',
    '[attr.aria-label]': 'label()',
    '[attr.aria-controls]': 'controls()',
    '[attr.aria-valuenow]': 'percent(value())',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    '[class.vertical]': "orientation() === 'vertical'",
    '(keydown)': 'onKeydown($event)',
    '(pointerdown)': 'onPointerDown($event)',
    '(dblclick)': 'resetSize.emit()',
  },
  template: '',
  styles: `
    :host {
      position: relative;
      flex: none;
      width: 5px;
      cursor: col-resize;
      background: transparent;
      touch-action: none;
    }
    :host(.vertical) {
      width: auto;
      height: 5px;
      cursor: row-resize;
    }
    :host::after {
      content: '';
      position: absolute;
      inset: 0 2px;
      background: var(--border);
    }
    :host(.vertical)::after {
      inset: 2px 0;
    }
    :host(:hover)::after,
    :host(:focus-visible)::after {
      background: var(--accent);
    }
  `,
})
export class Splitter {
  /** `vertical` separates top/bottom panes (horizontal line), `horizontal` left/right. */
  readonly orientation = input<'horizontal' | 'vertical'>('horizontal');
  readonly value = input.required<number>();
  readonly min = input.required<number>();
  readonly max = input.required<number>();
  readonly step = input(16);
  readonly pxPerUnit = input(1);
  readonly label = input.required<string>();
  readonly controls = input<string>();
  readonly valueChange = output<number>();
  readonly resetSize = output<void>();

  protected percent(v: number): number {
    return Math.round(((v - this.min()) / (this.max() - this.min())) * 100);
  }

  protected onKeydown(event: KeyboardEvent): void {
    const horizontal = this.orientation() === 'horizontal';
    const step = this.step() * (event.shiftKey ? 4 : 1);
    const keys: Record<string, number | 'min' | 'max'> = horizontal
      ? { ArrowLeft: -step, ArrowRight: step, Home: 'min', End: 'max' }
      : { ArrowUp: -step, ArrowDown: step, Home: 'min', End: 'max' };
    const action = keys[event.key];
    if (action === undefined) return;
    event.preventDefault();
    const next =
      action === 'min' ? this.min() : action === 'max' ? this.max() : this.value() + action;
    this.emit(next);
  }

  protected onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    const el = event.currentTarget as HTMLElement;
    el.setPointerCapture(event.pointerId);
    const horizontal = this.orientation() === 'horizontal';
    const start = horizontal ? event.clientX : event.clientY;
    const startValue = this.value();
    const move = (e: PointerEvent) => {
      const delta = (horizontal ? e.clientX : e.clientY) - start;
      this.emit(startValue + delta / this.pxPerUnit());
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    event.preventDefault();
  }

  private emit(v: number): void {
    this.valueChange.emit(Math.min(this.max(), Math.max(this.min(), v)));
  }
}
