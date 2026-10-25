import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  input,
  output,
  viewChildren,
} from '@angular/core';
import { IconButton } from './button';
import { Icon, IconName } from './icon';

export interface TabItem {
  id: string;
  label: string;
  closable?: boolean;
  /** Shown before the label, e.g. `table` for a table tab. */
  icon?: IconName;
  /** Short state hint shown after the label, e.g. "running". */
  badge?: string;
  /** Unsaved changes: a dot after the label, announced as "unsaved". */
  dirty?: boolean;
}

/**
 * WAI-ARIA tabs with automatic activation: one tab stop; Left/Right/Home/End move and
 * select; Delete or a middle-click closes a closable tab. Panels are rendered by the parent and must use
 * `id="{idPrefix}-panel-{tab.id}"` with `aria-labelledby="{idPrefix}-tab-{tab.id}"`.
 */
@Component({
  selector: 'app-tab-strip',
  imports: [Icon, IconButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './tab-strip.html',
  styleUrl: './tab-strip.scss',
})
export class TabStrip {
  readonly tabs = input.required<TabItem[]>();
  readonly selected = input.required<string>();
  readonly label = input.required<string>();
  readonly idPrefix = input.required<string>();
  /** Accessible name of the "add tab" button; no button when unset. */
  readonly addLabel = input<string>();
  readonly selectedChange = output<string>();
  readonly closeTab = output<string>();
  readonly addTab = output<void>();

  private readonly tabButtons = viewChildren<ElementRef<HTMLButtonElement>>('tab');

  protected onKeydown(event: KeyboardEvent, index: number): void {
    const tabs = this.tabs();
    const last = tabs.length - 1;
    const target: Record<string, number> = {
      ArrowLeft: index === 0 ? last : index - 1,
      ArrowRight: index === last ? 0 : index + 1,
      Home: 0,
      End: last,
    };
    if (event.key in target) {
      event.preventDefault();
      this.focusAndSelect(target[event.key]);
    } else if (event.key === 'Delete' && tabs[index].closable) {
      event.preventDefault();
      this.closeTab.emit(tabs[index].id);
    }
  }

  /**
   * Middle-click closes a closable tab, as in browsers and editors. The `mousedown` is
   * stopped too, so WebView2 doesn't start autoscroll.
   */
  protected onMiddleClick(event: MouseEvent, tab: TabItem): void {
    if (event.button !== 1 || !tab.closable) return;
    event.preventDefault();
    if (event.type === 'auxclick') this.closeTab.emit(tab.id);
  }

  private focusAndSelect(index: number): void {
    const tab = this.tabs()[index];
    this.selectedChange.emit(tab.id);
    this.tabButtons()[index]?.nativeElement.focus();
  }
}
