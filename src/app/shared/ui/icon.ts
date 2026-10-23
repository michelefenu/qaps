import {
  ChangeDetectionStrategy,
  Component,
  effect,
  ElementRef,
  inject,
  input,
} from '@angular/core';
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock,
  createElement,
  Database,
  Ellipsis,
  FlaskConical,
  House,
  Keyboard,
  Monitor,
  Moon,
  PanelLeft,
  Pencil,
  Play,
  Plug,
  Plus,
  Power,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Square,
  Sun,
  Table2,
  TriangleAlert,
  Unplug,
  Wrench,
  X,
} from 'lucide';

/**
 * App icon names mapped to Lucide (ISC licence, lucide.dev; D045). Import each icon by
 * name so the bundle only carries the ones used.
 */
const ICONS = {
  play: Play,
  stop: Square,
  plus: Plus,
  close: X,
  chevronRight: ChevronRight,
  chevronDown: ChevronDown,
  gear: Settings,
  pencil: Pencil,
  database: Database,
  table: Table2,
  sidebar: PanelLeft,
  search: Search,
  refresh: RefreshCw,
  power: Power,
  plug: Plug,
  unplug: Unplug,
  sun: Sun,
  moon: Moon,
  monitor: Monitor,
  keyboard: Keyboard,
  // Query states (B18): text plus icon, never colour alone (UX_SPEC §8).
  check: Check,
  alert: TriangleAlert,
  clock: Clock,
  question: CircleHelp,
  dots: Ellipsis,
  // Environments: never colour alone (UX_SPEC §1).
  envLocal: House,
  envDev: Wrench,
  envStaging: FlaskConical,
  envProd: ShieldAlert,
} as const;

export type IconName = keyof typeof ICONS;

/** Decorative icon; the surrounding control carries the accessible name. */
@Component({
  selector: 'app-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true', class: 'app-icon' },
  template: '',
  styles: `
    :host {
      display: inline-flex;
      flex: none;
    }
  `,
})
export class Icon {
  readonly name = input.required<IconName>();
  readonly size = input(16);

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // Lucide builds the SVG element itself; Angular's template sanitiser would strip it.
    effect(() => {
      const name = this.name();
      const filled = name === 'play' || name === 'stop';
      host.replaceChildren(
        createElement(ICONS[name], {
          width: this.size(),
          height: this.size(),
          'stroke-width': 2,
          fill: filled ? 'currentColor' : 'none',
        }),
      );
    });
  }
}
