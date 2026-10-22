import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { Button, Input } from '../../shared/ui/button';
import { Icon } from '../../shared/ui/icon';

/** Connection sidebar. B08: layout and empty state; profiles arrive with B10. */
@Component({
  selector: 'app-connection-sidebar',
  imports: [Button, Input, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="head">
      <h2 class="title" id="connections-title">Connections</h2>
    </div>
    <label class="search">
      <span class="visually-hidden">Filter connections</span>
      <app-icon name="search" [size]="14" />
      <input
        appInput
        type="search"
        placeholder="Filter"
        [value]="filter()"
        (input)="filter.set($any($event.target).value)"
      />
    </label>
    <div class="tree">
      <p class="empty">No connections yet.</p>
    </div>
    <div class="foot">
      <button
        appButton
        variant="ghost"
        disabled
        title="Connection profiles arrive in a later build"
      >
        <app-icon name="plus" [size]="14" /> New connection
      </button>
    </div>`,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--surface-1);
    }
    .head {
      padding: var(--space-2) var(--space-3) 0;
    }
    .title {
      margin: 0;
      color: var(--text-muted);
      font-size: var(--font-size-xs);
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .search {
      position: relative;
      display: flex;
      align-items: center;
      margin: var(--space-2) var(--space-3);
      color: var(--text-muted);
    }
    .search app-icon {
      position: absolute;
      left: 7px;
    }
    .search input {
      width: 100%;
      padding-left: 26px;
    }
    .tree {
      flex: 1;
      min-height: 0;
      overflow: auto;
      padding: 0 var(--space-3);
    }
    .empty {
      margin: var(--space-2) 0;
      color: var(--text-muted);
      font-size: var(--font-size-sm);
    }
    .foot {
      padding: var(--space-2) var(--space-2);
      border-top: 1px solid var(--border);
    }
  `,
})
export class ConnectionSidebar {
  protected readonly filter = signal('');
}
