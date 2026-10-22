import { Directive, input } from '@angular/core';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

/** `<button appButton variant="primary">`: text button with the base styles. */
@Directive({
  selector: 'button[appButton]',
  host: {
    class: 'btn',
    '[class.btn-primary]': "variant() === 'primary'",
    '[class.btn-ghost]': "variant() === 'ghost'",
    '[class.btn-danger]': "variant() === 'danger'",
    '[class.btn-sm]': "size() === 'sm'",
    '[attr.type]': 'type()',
  },
})
export class Button {
  readonly variant = input<ButtonVariant>('secondary');
  readonly size = input<'sm' | 'md'>('md');
  readonly type = input<'button' | 'submit'>('button');
}

/**
 * `<button appIconButton label="Close tab">`: icon-only button. `label` is required and
 * becomes both the accessible name and the tooltip.
 */
@Directive({
  selector: 'button[appIconButton]',
  host: {
    class: 'icon-btn',
    type: 'button',
    '[attr.aria-label]': 'label()',
    '[attr.title]': 'label()',
  },
})
export class IconButton {
  readonly label = input.required<string>();
}

/** `<input appInput>` / `<select appSelect>`: base field styles. */
@Directive({ selector: 'input[appInput]', host: { class: 'input' } })
export class Input {}

@Directive({ selector: 'select[appSelect]', host: { class: 'select' } })
export class Select {}
