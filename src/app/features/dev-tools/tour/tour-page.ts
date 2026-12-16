import { ChangeDetectionStrategy, Component, inject, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { invoke } from '@tauri-apps/api/core';
import { closeCompletion, startCompletion } from '@codemirror/autocomplete';
import { EditorView } from '@codemirror/view';
import { DEFAULT_PROFILE, ProfileInput, ProfilesIpc } from '../../../core/ipc/profiles.ipc';
import { HistoryIpc } from '../../../core/ipc/history.ipc';
import { ThemeService } from '../../../core/theme/theme.service';
import { ConnectionsStore } from '../../connections/connections.store';
import { ExplorerStore } from '../../connections/explorer.store';
import { QueryRunsStore } from '../../query-workspace/query-runs.store';
import { isActive, QueryPhase } from '../../query-workspace/query-state';
import { QueryTabsStore } from '../../query-workspace/query-tabs.store';
import { ResultLimitsStore } from '../../results-grid/result-limits';
import { WorkspaceShell } from '../../workspace/workspace-shell';

/** Ten rows 0–9, for portable row counts (D033). */
const DIGITS = `(${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `SELECT ${d} d`).join(' UNION ALL ')})`;

const README_QUERY = `SELECT c.name AS customer, c.country,
       COUNT(o.id) AS orders,
       SUM(o.total) AS revenue,
       MAX(o.ordered_at) AS last_order
FROM customers c
JOIN orders o ON o.customer_id = c.id
WHERE o.status <> 'cancelled'
GROUP BY c.id, c.name, c.country
ORDER BY revenue DESC`;

/**
 * Visual tour (B25, D036), dev-only (`QAPS_UI_TOUR=1`, `ipc-bench` builds). Hosts
 * the real workspace shell and walks it through its main states against the compose
 * database, pausing at each for `dev/tour/run-tour.sh` to screenshot the app window.
 * Setup goes through the stores; actions click the real buttons. Everything it creates
 * (a "tour …" profile and its history) is removed at the end, and the theme and result
 * limits are restored.
 */
@Component({
  selector: 'app-tour-page',
  imports: [WorkspaceShell],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-workspace-shell />`,
  styles: `
    :host {
      display: block;
      height: 100vh;
    }
  `,
})
export class TourPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly profiles = inject(ProfilesIpc);
  private readonly history = inject(HistoryIpc);
  private readonly connections = inject(ConnectionsStore);
  private readonly explorer = inject(ExplorerStore);
  private readonly tabs = inject(QueryTabsStore);
  private readonly runs = inject(QueryRunsStore);
  private readonly limits = inject(ResultLimitsStore);
  private readonly theme = inject(ThemeService);
  private readonly shots: { name: string; taken: boolean }[] = [];
  /** Assertions the tour can make without a screenshot (B27). */
  private readonly checks: { name: string; ok: boolean; detail?: unknown }[] = [];

  async ngOnInit(): Promise<void> {
    if (this.route.snapshot.queryParamMap.get('auto') !== '1') return;
    let error: unknown = null;
    try {
      await (this.route.snapshot.queryParamMap.get('set') === 'readme'
        ? this.readme()
        : this.tour());
    } catch (err) {
      error = err instanceof Error ? err.message : err;
    }
    await invoke('ipc_bench_report', {
      report: { page: 'tour', shots: this.shots, checks: this.checks, error },
    });
  }

  private async tour(): Promise<void> {
    const env = (name: string) => invoke<string | null>('ipc_bench_env', { name });
    const input: ProfileInput = {
      ...DEFAULT_PROFILE,
      name: `tour ${Date.now()}`,
      environment: 'staging',
      host: (await env('QAPS_E2E_HOST')) ?? '127.0.0.1',
      port: Number((await env('QAPS_E2E_PORT')) ?? 33306),
      username: (await env('QAPS_E2E_USER')) ?? 'qaps_e2e',
      defaultSchema: 'qaps_test',
      tlsMode: 'required',
      passwordStorage: 'session',
      queryTimeoutMs: 120_000,
    };
    // Profiles and history left by a tour that was killed before its cleanup.
    await this.removeLeftovers();
    const theme = this.theme.mode();
    const maxRows = this.limits.maxRows();
    const profile = await this.profiles.create(input, await env('QAPS_E2E_PASSWORD'));
    try {
      await this.connections.load();
      await this.until(() => this.tabs.current() !== null);
      const tab = this.tabs.add(profile.id);
      await this.pause();
      await this.shot('workspace');

      await this.run(tab.id, 'SELECT * FROM codec_values ORDER BY id');
      await this.shot('results-codec');

      await this.explorer.connect(profile.id);
      await this.explorer.toggleSchema(profile.id, 'qaps_test');
      await this.explorer.toggleTable(profile.id, 'qaps_test', 'codec_values');
      await this.pause();
      await this.shot('schema-tree');

      await this.run(tab.id, 'SELECT * FROM no_such_table_tour');
      this.click('[aria-label="Result views"] [role="tab"]', 'Messages');
      await this.pause();
      document.querySelector<HTMLElement>('.log details summary')?.click();
      await this.pause();
      await this.shot('messages-error');
      this.click('.message-actions button', 'Copy diagnostics');
      await this.until(() => document.querySelector('app-diagnostics-dialog') !== null);
      await this.shot('diagnostics');
      this.click('app-diagnostics-dialog [dialog-actions] button', 'Close');
      await this.pause();

      this.limits.setMaxRows(10_000);
      await this.run(
        tab.id,
        `SELECT a.d + 10 * b.d + 100 * c.d + 1000 * e.d + 10000 * f.d AS i, REPEAT('x', 20) AS pad ` +
          `FROM ${DIGITS} a, ${DIGITS} b, ${DIGITS} c, ${DIGITS} e, ${DIGITS} f LIMIT 12000`,
      );
      this.click('[aria-label="Result views"] [role="tab"]', 'Results');
      await this.pause();
      await this.shot('results-truncated');
      this.limits.setMaxRows(maxRows);

      await this.run(tab.id, 'CALL two_sets()');
      this.click('[aria-label="Result views"] [role="tab"]', 'Results');
      await this.pause();
      await this.shot('result-sets');

      this.type('SELECT SLEEP(20)');
      this.click('.run-toggle');
      await this.until(() => this.runs.get(tab.id).phase === 'running');
      await this.pause(800);
      await this.shot('running');
      this.click('.run-toggle');
      await this.until(() => !isActive(this.runs.get(tab.id).phase), 10_000);
      await this.pause();
      await this.shot('cancelled');

      this.click('[aria-label="Activity bar"] [data-id="history"]');
      await this.pause(600);
      await this.shot('history');
      this.click('[aria-label="Activity bar"] [data-id="connections"]');

      await this.profiles.update(
        profile.id,
        { ...input, environment: 'production', protected: true },
        null,
      );
      await this.connections.load();
      await this.pause();
      this.type('UPDATE codec_values SET vc = vc WHERE id = 0');
      this.click('.run-toggle');
      await this.until(() => document.querySelector('app-run-confirm-dialog') !== null);
      await this.pause();
      await this.shot('protected-confirm');
      this.click('app-run-confirm-dialog [dialog-actions] button', 'Cancel');
      await this.pause();

      this.click('[aria-label="Settings"]');
      await this.until(() => document.querySelector('app-settings-dialog') !== null);
      await this.pause();
      await this.shot('settings');
      document.querySelector<HTMLElement>('app-dialog-frame [aria-label="Close dialog"]')?.click();
      await this.pause();

      this.theme.set('light');
      await this.run(tab.id, 'SELECT * FROM codec_values ORDER BY id', true);
      this.click('[aria-label="Result views"] [role="tab"]', 'Results');
      await this.pause();
      await this.shot('results-light');

      // B27: our Quit in the app menu, and a close request held while work is unsaved.
      const menu = await invoke<string[]>('bench_app_menu');
      this.checks.push({
        name: 'app menu Quit goes through the guard',
        ok: menu.includes('custom:Quit QAPS') && !menu.some((m) => m.startsWith('predefined:Quit')),
        detail: menu,
      });
      this.theme.set(theme);
      this.type('SELECT 1 -- not saved');
      await invoke('bench_close_window');
      await this.until(() => document.querySelector('app-quit-dialog') !== null);
      await this.pause();
      await this.shot('quit-dialog');
      const text = document.querySelector('app-quit-dialog')?.textContent ?? '';
      this.checks.push({
        name: 'closing with an unsaved tab asks first',
        ok: text.includes('Unsaved tabs') && text.includes(tab.title),
      });
      this.click('app-quit-dialog [dialog-actions] button', 'Cancel');
      await this.pause(2500);
      // Still here after the 2 s safety valve: the page answered and Cancel kept the app.
      this.checks.push({ name: 'Cancel keeps the app running', ok: true });
    } finally {
      this.theme.set(theme);
      this.limits.setMaxRows(maxRows);
      await this.profiles.delete(profile.id).catch(() => undefined);
      await this.removeLeftovers();
    }
  }

  /**
   * README screenshots (`QAPS_UI_TOUR=set=readme`): the `shop` schema from
   * dev/demo/shop.sql, in both themes. Run it with a throwaway HOME so the sidebar shows
   * only this profile (see dev/tour/run-tour.sh).
   */
  private async readme(): Promise<void> {
    const env = (name: string) => invoke<string | null>('ipc_bench_env', { name });
    const input: ProfileInput = {
      ...DEFAULT_PROFILE,
      name: 'shop',
      host: (await env('QAPS_E2E_HOST')) ?? '127.0.0.1',
      port: Number((await env('QAPS_E2E_PORT')) ?? 33306),
      username: (await env('QAPS_E2E_USER')) ?? 'qaps_e2e',
      defaultSchema: 'shop',
      tlsMode: 'required',
      passwordStorage: 'session',
    };
    const theme = this.theme.mode();
    const profile = await this.profiles.create(input, await env('QAPS_E2E_PASSWORD'));
    try {
      this.theme.set('dark');
      await this.connections.load();
      await this.until(() => this.tabs.current() !== null);
      const tab = this.tabs.add(profile.id);
      await this.explorer.connect(profile.id);
      await this.explorer.toggleSchema(profile.id, 'shop');
      await this.explorer.toggleTable(profile.id, 'shop', 'orders');
      await this.run(tab.id, README_QUERY);
      await this.pause(600);
      await this.shot('hero');

      // Completion offers the join condition from the foreign key (D050).
      const view = this.type(
        'SELECT o.id, o.ordered_at, c.name\nFROM orders o\nJOIN customers c ON ',
      );
      view.focus();
      startCompletion(view);
      await this.until(() => document.querySelector('.cm-tooltip-autocomplete') !== null);
      await this.pause(500);
      await this.shot('autocomplete');
      closeCompletion(view);

      this.theme.set('light');
      const orders = Array.from(document.querySelectorAll<HTMLElement>('li.kind-table')).find(
        (el) => el.title === 'orders' || el.title.startsWith('orders - '),
      );
      orders?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await this.until(() => document.querySelector('.modes') !== null);
      this.click('.modes button', 'Structure');
      await this.pause(1000);
      await this.shot('table-structure');

      await this.profiles.update(
        profile.id,
        { ...input, environment: 'production', protected: true },
        null,
      );
      await this.connections.load();
      this.tabs.select(tab.id);
      await this.pause();
      this.type("UPDATE orders SET status = 'shipped' WHERE id = 42");
      this.click('.run-toggle');
      await this.until(() => document.querySelector('app-run-confirm-dialog') !== null);
      await this.pause();
      await this.shot('production-confirm');
      this.click('app-run-confirm-dialog [dialog-actions] button', 'Cancel');
      await this.pause();
    } finally {
      this.theme.set(theme);
      await this.profiles.delete(profile.id).catch(() => undefined);
      await this.connections.load();
    }
  }

  /** Deletes every `tour <timestamp>` profile and its history; nothing else. */
  private async removeLeftovers(): Promise<void> {
    const tourName = /^tour \d{13}$/;
    for (const p of await this.profiles.list().catch(() => [])) {
      if (tourName.test(p.name)) await this.profiles.delete(p.id).catch(() => undefined);
    }
    const left = await this.history.list({ search: 'tour ', limit: 500 }).catch(() => []);
    for (const e of left) {
      if (tourName.test(e.profileName)) await this.history.delete(e.id).catch(() => false);
    }
    await this.connections.load();
  }

  /** Types `sql` into the editor and presses Run; confirms a protected run if asked. */
  private async run(tabId: string, sql: string, confirm = false): Promise<QueryPhase> {
    this.type(sql);
    this.click('.run-toggle');
    if (confirm || document.querySelector('app-run-confirm-dialog')) {
      await this.pause();
      this.click('app-run-confirm-dialog [dialog-actions] button', 'Run on');
    }
    await this.until(() => this.runs.get(tabId).phase !== 'idle');
    // Generous: with the window hidden or the screen locked, WebKit throttles the grid's
    // flushes and a 10k-row result streams slowly.
    await this.until(() => !isActive(this.runs.get(tabId).phase), 90_000);
    await this.pause(400);
    return this.runs.get(tabId).phase;
  }

  /** Replaces the editor text with `sql`, cursor at the end. */
  private type(sql: string): EditorView {
    const dom = document.querySelector<HTMLElement>('.cm-editor');
    const view = dom ? EditorView.findFromDOM(dom) : null;
    if (!view) throw new Error('editor not found');
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: sql },
      selection: { anchor: sql.length },
    });
    return view;
  }

  /** Clicks the first `selector` match whose text contains `text` (any, if omitted). */
  private click(selector: string, text?: string): void {
    const match = Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
      (el) => !text || el.textContent?.includes(text),
    );
    if (!match) throw new Error(`nothing to click: ${selector} ${text ?? ''}`);
    match.click();
  }

  private async shot(name: string): Promise<void> {
    const taken = await invoke<boolean>('tour_shot', { name });
    this.shots.push({ name, taken });
  }

  private pause(ms = 300): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  private async until(check: () => boolean, timeoutMs = 10_000): Promise<void> {
    const start = performance.now();
    while (!check()) {
      if (performance.now() - start > timeoutMs) throw new Error('tour step timed out');
      await this.pause(50);
    }
  }
}
