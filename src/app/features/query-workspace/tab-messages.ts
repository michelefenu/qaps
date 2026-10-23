import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { AppVersion } from '../../core/ipc/app.ipc';
import { Button } from '../../shared/ui/button';
import { AppDialog } from '../../shared/ui/dialog';
import { Icon } from '../../shared/ui/icon';
import { DiagnosticInput } from './diagnostics';
import { DiagnosticsDialog } from './diagnostics-dialog';
import { LoggedMessage, QueryTab } from './query-tabs.store';

/**
 * The tab's Messages panel (B17): every notice since the tab opened, newest first,
 * kept until cleared. Errors show a summary with details on demand (UX_SPEC §4) and
 * offer Copy diagnostics and the recovery that fits: Reconnect for a discarded
 * session, Test connection for a failed connect. Never a Retry.
 */
@Component({
  selector: 'app-tab-messages',
  imports: [Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (newestFirst().length === 0) {
      <p class="empty">No messages.</p>
    } @else {
      <div class="bar">
        <span class="count">{{ countLabel() }}</span>
        <button appButton size="sm" variant="ghost" (click)="clear.emit()">Clear messages</button>
      </div>
      <ol class="log" aria-label="Messages">
        @for (m of newestFirst(); track m.id) {
          <!-- No live roles here: the shell announces each outcome once (B18). -->
          <li class="message" [class.error]="m.severity === 'error'">
            <p class="message-title">
              @if (m.severity === 'error') {
                <app-icon name="alert" [size]="12" /><span class="visually-hidden">Error:</span>
              }
              <time [attr.datetime]="iso(m.at)">{{ time(m.at) }}</time>
              {{ m.title }}
            </p>
            @if (m.detail) {
              <p class="message-detail">{{ m.detail }}</p>
            }
            @if (m.note) {
              <p class="message-note">{{ m.note }}</p>
            }
            @if (m.error; as e) {
              <details class="details">
                <summary>Details</summary>
                <dl>
                  <dt>Category</dt>
                  <dd>{{ e.category }}{{ e.reason ? ' · ' + e.reason : '' }}</dd>
                  <dt>Phase</dt>
                  <dd>{{ e.phase }}</dd>
                  @if (e.elapsedMs !== undefined) {
                    <dt>Elapsed</dt>
                    <dd class="mono">{{ e.elapsedMs }} ms</dd>
                  }
                  @if (e.mysqlCode) {
                    <dt>MySQL code</dt>
                    <dd class="mono">
                      {{ e.mysqlCode }}{{ e.sqlState ? ' (' + e.sqlState + ')' : '' }}
                    </dd>
                  }
                  <dt>Retry safety</dt>
                  <dd>{{ retryText[e.retrySafety] }}</dd>
                  @if (e.queryId) {
                    <dt>Query id</dt>
                    <dd class="mono">{{ e.queryId }}</dd>
                  }
                  @if (e.driverMessage) {
                    <dt>Server message</dt>
                    <dd class="mono">{{ e.driverMessage }}</dd>
                  }
                </dl>
              </details>
            }
            @if (actionsFor(m).length > 0 || m.error) {
              <div class="message-actions">
                @if (m.actions?.includes('reconnect') && tab().session.status !== 'open') {
                  <button
                    appButton
                    size="sm"
                    [disabled]="reconnecting() || running()"
                    (click)="reconnect.emit()"
                  >
                    <app-icon name="refresh" [size]="12" />
                    {{ reconnecting() ? 'Reconnecting…' : 'Reconnect' }}
                  </button>
                }
                @if (m.actions?.includes('test')) {
                  <button appButton size="sm" [disabled]="testing()" (click)="test.emit(m.id)">
                    {{ testing() ? 'Testing…' : 'Test connection' }}
                  </button>
                }
                @if (m.error) {
                  <button appButton size="sm" variant="ghost" (click)="diagnostics(m)">
                    Copy diagnostics…
                  </button>
                }
              </div>
            }
          </li>
        }
      </ol>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin: var(--space-2) var(--space-4) 0;
    }
    .count {
      color: var(--text-muted);
      font-size: var(--font-size-xs);
    }
    .log {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .message {
      margin: var(--space-3) var(--space-4);
      padding-left: var(--space-3);
      border-left: 3px solid var(--accent);
    }
    .message.error {
      border-left-color: var(--danger);
    }
    .message p {
      margin: 0;
    }
    .message-title {
      font-weight: 600;
    }
    .message-title app-icon {
      margin-right: var(--space-1);
      vertical-align: -1px;
    }
    .message-title time {
      margin-right: var(--space-2);
      color: var(--text-muted);
      font-weight: 400;
      font-variant-numeric: tabular-nums;
    }
    .message-detail {
      margin-top: var(--space-1) !important;
      white-space: pre-line;
      color: var(--text-muted);
      max-width: 80ch;
    }
    .message-note {
      margin-top: var(--space-2) !important;
      max-width: 80ch;
    }
    .details {
      margin-top: var(--space-2);
      font-size: var(--font-size-sm);
    }
    .details summary {
      cursor: pointer;
      color: var(--text-muted);
    }
    .details dl {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: var(--space-1) var(--space-4);
      margin: var(--space-2) 0 0;
    }
    .details dt {
      color: var(--text-muted);
    }
    .details dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .mono {
      font-family: var(--font-mono);
    }
    .message-actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
      margin-top: var(--space-2);
    }
    .empty {
      margin: var(--space-4);
      color: var(--text-muted);
    }
  `,
})
export class TabMessages {
  private readonly dialog = inject(AppDialog);
  readonly tab = input.required<QueryTab>();
  readonly app = input<AppVersion | null>(null);
  readonly reconnecting = input(false);
  readonly running = input(false);
  readonly testing = input(false);
  readonly reconnect = output<void>();
  readonly test = output<number>();
  readonly clear = output<void>();

  protected readonly newestFirst = computed(() => this.tab().messages.slice().reverse());
  protected readonly countLabel = computed(() => {
    const n = this.tab().messages.length;
    return `${n} ${n === 1 ? 'message' : 'messages'}`;
  });
  protected readonly retryText = {
    safe: 'Safe: nothing ran on the server',
    unsafe: 'Unsafe: the statement may have run',
    unknown: 'Unknown',
  } as const;

  protected actionsFor(m: LoggedMessage): string[] {
    return m.actions ?? [];
  }

  protected iso(ms: number): string {
    return new Date(ms).toISOString();
  }

  protected time(ms: number): string {
    return new Date(ms).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  protected diagnostics(m: LoggedMessage): void {
    const data: DiagnosticInput = {
      title: m.title,
      at: m.at,
      error: m.error,
      context: m.context,
      app: this.app(),
      platform: navigator.platform || navigator.userAgent,
    };
    this.dialog.open<DiagnosticsDialog, DiagnosticInput, void>(DiagnosticsDialog, {
      label: 'Copy diagnostics',
      data,
    });
  }
}
