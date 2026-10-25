import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DIALOG_DATA, DialogFrame } from '../../shared/ui/dialog';

export interface Shortcut {
  /** Keys joined with `+`; `Mod` is Cmd on macOS and Ctrl elsewhere. */
  keys: string;
  action: string;
}

/**
 * Every keyboard shortcut (B18). The single source for the in-app list and for
 * docs/UX_SPEC §6; chosen not to clash with CodeMirror's default keymap.
 */
export const SHORTCUTS: Shortcut[] = [
  { keys: 'Mod+Enter', action: 'Run the selection, or the whole editor' },
  { keys: 'Mod+Shift+Enter', action: 'Run to a CSV file (every row, no result limit)' },
  { keys: 'Mod+.', action: 'Stop the running statement' },
  { keys: 'Mod+S', action: 'Save the tab as a draft' },
  { keys: 'Mod+T', action: 'New query tab' },
  { keys: 'Mod+L', action: 'Focus the editor' },
  { keys: 'Mod+B', action: 'Show or hide the sidebar' },
  { keys: 'F6 / Shift+F6', action: 'Next / previous region (header, activity bar, sidebar…)' },
  { keys: '← → Home End', action: 'Move between tabs in a tab strip' },
  { keys: 'Delete', action: 'Close the focused query tab (or middle-click it)' },
  { keys: '↑ ↓ ← →', action: 'Move in the schema tree and the results grid' },
  { keys: 'Enter', action: 'On a table in the schema tree: open its table tab (first 1,000 rows)' },
  { keys: 'Mod+C', action: 'In results: copy the selected rows, else the focused cell' },
  { keys: 'Mod+Shift+C', action: 'In results: copy the focused row' },
  { keys: 'Escape', action: 'Close a dialog or popup (never stops a query)' },
  { keys: 'Mod+/', action: 'Show this list' },
];

/** Renders `Mod` for this platform. */
export function keyLabel(keys: string, mac: boolean): string {
  return keys.replaceAll('Mod', mac ? '⌘' : 'Ctrl');
}

@Component({
  selector: 'app-shortcuts-dialog',
  imports: [DialogFrame],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-dialog-frame title="Keyboard shortcuts">
    <table class="list">
      <tbody>
        @for (s of shortcuts; track s.keys) {
          <tr>
            <th scope="row">
              <kbd>{{ label(s.keys) }}</kbd>
            </th>
            <td>{{ s.action }}</td>
          </tr>
        }
      </tbody>
    </table>
  </app-dialog-frame>`,
  styles: `
    .list {
      border-collapse: collapse;
      font-size: var(--font-size-sm);
    }
    th {
      padding: var(--space-1) var(--space-4) var(--space-1) 0;
      text-align: left;
      font-weight: 400;
      white-space: nowrap;
    }
    td {
      padding: var(--space-1) 0;
    }
    kbd {
      padding: 1px 6px;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      background: var(--surface-0);
      font-family: var(--font-mono);
      font-size: var(--font-size-xs);
    }
  `,
})
export class ShortcutsDialog {
  private readonly mac = inject<boolean>(DIALOG_DATA);
  protected readonly shortcuts = SHORTCUTS;
  protected label(keys: string): string {
    return keyLabel(keys, this.mac);
  }
}
