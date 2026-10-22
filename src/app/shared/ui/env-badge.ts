import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Icon, IconName } from './icon';

export type Environment = 'local' | 'development' | 'staging' | 'production';

const ENVIRONMENTS: Record<Environment, { label: string; icon: IconName }> = {
  local: { label: 'Local', icon: 'envLocal' },
  development: { label: 'Development', icon: 'envDev' },
  staging: { label: 'Staging', icon: 'envStaging' },
  production: { label: 'Production', icon: 'envProd' },
};

/** Environment identity: text + icon + colour, never colour alone (UX_SPEC §1). */
@Component({
  selector: 'app-env-badge',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class]': "'env env-' + env()", '[class.env-strong]': 'strong()' },
  template: `<app-icon [name]="meta().icon" [size]="12" />
    <span class="env-label">{{ meta().label }}</span>
    @if (name(); as n) {
      <span class="env-sep" aria-hidden="true">•</span><span class="env-name">{{ n }}</span>
    }`,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: var(--space-1);
      height: 20px;
      padding: 0 6px;
      border: 1px solid var(--env-colour);
      border-radius: var(--radius-sm);
      color: var(--env-colour);
      font-size: var(--font-size-xs);
      font-weight: 600;
      white-space: nowrap;
    }
    :host(.env-strong) {
      background: var(--env-colour);
      color: var(--env-text);
    }
    .env-label {
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .env-name {
      font-weight: 500;
    }
    :host(.env-local) {
      --env-colour: var(--env-local);
    }
    :host(.env-development) {
      --env-colour: var(--env-dev);
    }
    :host(.env-staging) {
      --env-colour: var(--env-staging);
    }
    :host(.env-production) {
      --env-colour: var(--env-prod);
    }
  `,
})
export class EnvBadge {
  readonly env = input.required<Environment>();
  readonly name = input<string>();
  /** Filled style; production always uses it so the warning stays loud. */
  readonly filled = input(false);
  protected readonly meta = computed(() => ENVIRONMENTS[this.env()]);
  protected readonly strong = computed(() => this.filled() || this.env() === 'production');
}
