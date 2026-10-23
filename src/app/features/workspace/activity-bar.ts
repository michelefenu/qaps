import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { IconButton } from '../../shared/ui/button';
import { Icon, IconName } from '../../shared/ui/icon';

export type SidebarView = 'connections' | 'history';

interface Item {
  id: SidebarView | 'shortcuts' | 'settings';
  icon: IconName;
}

const VIEWS: Item[] = [
  { id: 'connections', icon: 'database' },
  { id: 'history', icon: 'clock' },
];
const ACTIONS: Item[] = [
  { id: 'shortcuts', icon: 'keyboard' },
  { id: 'settings', icon: 'gear' },
];
const ORDER = [...VIEWS, ...ACTIONS].map((i) => i.id);

/**
 * The fixed left bar (B30, D043): the sidebar's views on top, Shortcuts and Settings at
 * the bottom. Clicking the shown view hides the sidebar; the host decides. A WAI-ARIA
 * vertical toolbar: one tab stop, arrows and Home/End move between buttons.
 */
@Component({
  selector: 'app-activity-bar',
  imports: [IconButton, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'toolbar',
    'aria-label': 'Activity bar',
    'aria-orientation': 'vertical',
    '(keydown)': 'onKeydown($event)',
  },
  template: `
    @for (item of views; track item.id) {
      <button
        appIconButton
        class="item"
        [label]="label(item.id)"
        [attr.aria-pressed]="!collapsed() && view() === item.id"
        aria-controls="sidebar"
        [attr.data-id]="item.id"
        [tabindex]="item.id === stop() ? 0 : -1"
        (focus)="stop.set(item.id)"
        (click)="viewClick.emit($any(item.id))"
      >
        <app-icon [name]="item.icon" [size]="20" />
      </button>
    }
    <span class="spacer"></span>
    @for (item of actions; track item.id) {
      <button
        appIconButton
        class="item"
        [label]="label(item.id)"
        [attr.data-id]="item.id"
        [tabindex]="item.id === stop() ? 0 : -1"
        (focus)="stop.set(item.id)"
        (click)="item.id === 'settings' ? settings.emit() : shortcuts.emit()"
      >
        <app-icon [name]="item.icon" [size]="20" />
      </button>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex: none;
      flex-direction: column;
      align-items: center;
      gap: var(--space-1);
      width: 40px;
      padding: var(--space-1) 0;
      border-right: 1px solid var(--border);
      background: var(--surface-2);
    }
    .spacer {
      flex: 1;
    }
    .item {
      position: relative;
      width: 32px;
      height: 32px;

      &:hover:not(:disabled) {
        background: var(--surface-1);
      }
      // The shown view: an accent mark on the bar's edge as well as the stronger icon
      // colour, so it never relies on colour alone.
      &[aria-pressed='true']::before {
        content: '';
        position: absolute;
        top: 6px;
        bottom: 6px;
        left: -4px;
        width: 2px;
        border-radius: 1px;
        background: var(--accent);
      }
    }
  `,
})
export class ActivityBar {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** The sidebar's current view, and whether the sidebar is hidden. */
  readonly view = input<SidebarView>('connections');
  readonly collapsed = input(false);
  /** `Ctrl` or `⌘`, for the tooltips. */
  readonly modKey = input('Ctrl');
  readonly viewClick = output<SidebarView>();
  readonly shortcuts = output<void>();
  readonly settings = output<void>();

  protected readonly views = VIEWS;
  protected readonly actions = ACTIONS;
  /** The button holding the toolbar's single tab stop. */
  protected readonly stop = signal<Item['id']>('connections');

  protected label(id: Item['id']): string {
    const mod = this.modKey();
    switch (id) {
      case 'connections':
      case 'history': {
        const name = id === 'connections' ? 'Connections' : 'History';
        return !this.collapsed() && this.view() === id
          ? `${name} (click or ${mod}+B to hide the sidebar)`
          : name;
      }
      case 'shortcuts':
        return `Keyboard shortcuts (${mod}+/)`;
      case 'settings':
        return 'Settings';
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    const index = ORDER.indexOf(this.stop());
    const next =
      event.key === 'ArrowDown'
        ? Math.min(ORDER.length - 1, index + 1)
        : event.key === 'ArrowUp'
          ? Math.max(0, index - 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? ORDER.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    this.stop.set(ORDER[next]);
    this.host.nativeElement.querySelector<HTMLElement>(`[data-id="${ORDER[next]}"]`)?.focus();
  }
}
