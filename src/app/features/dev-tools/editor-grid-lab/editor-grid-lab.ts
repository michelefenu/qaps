import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  inject,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { completionStatus, startCompletion } from '@codemirror/autocomplete';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { CellValue, ColumnInfo } from '../../../core/ipc/cell-value';
import { expectSucceeded, RowStreamIpc } from '../../../core/ipc/row-stream';
import { EditorShortcut, RunRequest, SqlEditor } from '../../query-workspace/sql-editor/sql-editor';
import { ResultsGrid } from '../../results-grid/results-grid';
import { frameOrTimeout, FrameStats, measureFrames, nextFrame } from './frame-stats';

interface LabParams {
  rows: number;
  columns: number;
  credits: number;
  /** 1 = only stream rows into the grid; works without animation frames. */
  loadOnly: number;
  /** 1 = the query results configuration: row checkboxes and click selection (B15). */
  selectable: number;
}

const DEFAULTS: LabParams = {
  rows: 50_000,
  columns: 10,
  credits: 16,
  loadOnly: 0,
  selectable: 0,
};

const SAMPLE_SQL = `-- Threshold SQL editor/grid spike (B06)
SELECT o.id, o.created_at, c.name, SUM(l.amount) AS total
FROM orders o
JOIN customers c ON c.id = o.customer_id
LEFT JOIN order_lines l ON (l.order_id = o.id)
WHERE o.created_at >= '2026-01-01 00:00:00.000000'
GROUP BY o.id, o.created_at, c.name
ORDER BY total DESC
LIMIT 100;
`;

/** Reports an autorun milestone to the backend watchdog log (best effort). */
const stage = (name: string) => invoke('ipc_bench_stage', { name }).catch(() => undefined);

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Browser-only stand-in for the Rust synthetic generator (`npm start` preview). */
function browserColumns(n: number): ColumnInfo[] {
  const kinds: [string, ColumnInfo['kind'], string][] = [
    ['id', 'integer', 'BIGINT'],
    ['amount', 'decimal', 'DECIMAL'],
    ['code', 'text', 'VARCHAR'],
    ['at', 'dateTime', 'DATETIME'],
    ['maybe', 'integer', 'INT'],
  ];
  return Array.from({ length: n }, (_, i) => {
    const [name, kind, dbType] = kinds[i % kinds.length];
    return {
      name: `${name}_${i}`,
      table: 'synthetic',
      schema: '',
      dbType,
      kind,
      unsigned: false,
      nullable: true,
      decimals: 0,
      length: 0,
    };
  });
}

function browserRow(index: number, n: number): CellValue[] {
  return Array.from({ length: n }, (_, i): CellValue => {
    switch (i % 5) {
      case 0:
        return { t: 'int', v: index };
      case 1:
        return {
          t: 'decimal',
          v: `${(index * 7) % 100000}.${String(index % 10000).padStart(4, '0')}`,
        };
      case 2:
        return { t: 'text', v: index % 11 === 0 ? '' : `C-${(index * 2654435761) >>> 0}` };
      case 3:
        return {
          t: 'dateTime',
          v: {
            raw: `2026-01-01 00:00:${String(index % 60).padStart(2, '0')}.000001`,
            precision: 6,
          },
        };
      default:
        return index % 3 === 0 ? { t: 'null' } : { t: 'int', v: index % 1000 };
    }
  });
}

interface LoadResult {
  source: 'tauri' | 'browser';
  rows: number;
  firstRowsMs: number;
  allRowsMs: number;
}

/** Dev-only page for B06: editor + grid behaviour and performance in each webview. */
@Component({
  selector: 'app-editor-grid-lab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, SqlEditor, ResultsGrid],
  templateUrl: './editor-grid-lab.html',
  styleUrl: './editor-grid-lab.scss',
})
export class EditorGridLab implements OnInit {
  private readonly streams = inject(RowStreamIpc);
  private readonly route = inject(ActivatedRoute);
  private readonly editor = viewChild.required(SqlEditor);
  private readonly grid = viewChild.required(ResultsGrid);

  protected readonly sampleSql = SAMPLE_SQL;
  protected readonly modLabel = isMac() ? 'Cmd' : 'Ctrl';
  protected readonly params: LabParams = { ...DEFAULTS };
  protected readonly busy = signal(false);
  protected readonly status = signal('Idle');
  protected readonly keyLog = signal<string[]>([]);
  protected readonly lastRun = signal<string | null>(null);
  protected readonly report = signal<unknown>(null);

  private readonly shortcutsSeen = new Set<string>();

  async ngOnInit(): Promise<void> {
    const query = this.route.snapshot.queryParamMap;
    for (const key of Object.keys(DEFAULTS) as (keyof LabParams)[]) {
      const value = query.get(key);
      if (value !== null && !Number.isNaN(Number(value))) this.params[key] = Number(value);
    }
    if (query.get('auto') === '1') {
      // Let the editor and grid views initialise first.
      await new Promise((r) => setTimeout(r, 0));
      await stage('editor-grid started');
      const report = await this.runAll();
      await invoke('ipc_bench_report', { report });
    }
  }

  /** Document-level log of shortcut-like keys, to see which ones reach the page at all. */
  @HostListener('document:keydown', ['$event'])
  protected onKeydown(event: KeyboardEvent): void {
    const mod = isMac() ? event.metaKey : event.ctrlKey;
    if (!mod && event.key !== 'Escape') return;
    const name = `${mod ? `${this.modLabel}+` : ''}${event.key}`;
    this.logKey(`keydown ${name}${event.defaultPrevented ? ' (handled by editor)' : ''}`);
    // Ctrl/Cmd+L focuses the editor. CodeMirror binds select-line to Alt-L (Ctrl-L on
    // macOS), not Mod-L, so there is no conflict inside the editor (D010).
    if (mod && event.key.toLowerCase() === 'l') {
      event.preventDefault();
      this.editor().focus();
      this.logKey('→ focus editor');
    }
  }

  protected onShortcut(shortcut: EditorShortcut): void {
    this.shortcutsSeen.add(shortcut);
    this.logKey(`editor shortcut: ${shortcut}`);
  }

  protected onRun(request: RunRequest): void {
    this.lastRun.set(request.sql.slice(0, 200));
  }

  protected async load(): Promise<LoadResult> {
    this.busy.set(true);
    this.status.set('Loading…');
    try {
      const result = isTauri() ? await this.loadFromTauri() : await this.loadInBrowser();
      this.status.set(
        `${result.rows} rows (${result.source}): first rows ${result.firstRowsMs} ms, all ${result.allRowsMs} ms`,
      );
      return result;
    } finally {
      this.busy.set(false);
    }
  }

  protected async scrollTest(): Promise<{
    smooth: FrameStats;
    fling: FrameStats;
    jumps: FrameStats;
  }> {
    const grid = this.grid();
    const viewport = grid.viewport();
    if (!viewport) throw new Error('grid viewport not found');
    this.status.set('Scrolling…');
    viewport.scrollTop = 0;
    await nextFrame();
    // ~wheel/trackpad scrolling: 60 px per frame for 300 frames.
    const smooth = await measureFrames(300, () => (viewport.scrollTop += 60));
    // Fast fling: 2,000 px per frame, every frame renders new rows.
    const fling = await measureFrames(200, () => (viewport.scrollTop += 2000));
    // Random jumps across the whole result (scrollbar drags).
    const rows = grid.rowCount;
    const jumps = await measureFrames(100, (i) =>
      grid.ensureIndexVisible(Math.floor((((i * 7919) % 100) / 100) * rows)),
    );
    this.status.set('Scroll test done');
    return { smooth, fling, jumps };
  }

  protected async editorTest(): Promise<Record<string, unknown>> {
    const view = this.editor().editorView;
    if (!view) throw new Error('editor not ready');
    this.status.set('Editor test…');

    // Large document: 5,000 lines.
    const big = Array.from({ length: 625 }, () => SAMPLE_SQL.trim()).join('\n');
    const t0 = performance.now();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: big } });
    await nextFrame();
    const loadBigDocMs = Math.round(performance.now() - t0);

    // Typing at the end of the big document, one character per frame.
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    const typing = await measureFrames(200, (i) => {
      const pos = view.state.selection.main.head;
      view.dispatch({
        changes: { from: pos, insert: i % 40 === 39 ? '\n' : 'x' },
        selection: { anchor: pos + 1 },
      });
    });

    // Keyword completion.
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: 'SEL' },
      selection: { anchor: 3 },
    });
    startCompletion(view);
    let completion = completionStatus(view.state);
    for (let i = 0; i < 30 && completion !== 'active'; i++) {
      await nextFrame();
      completion = completionStatus(view.state);
    }

    // Synthetic key events reach the keymap (does not prove the OS/webview lets them through).
    this.shortcutsSeen.clear();
    const press = (key: string, mod: boolean) =>
      view.contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
          metaKey: mod && isMac(),
          ctrlKey: mod && !isMac(),
        }),
      );
    press('Escape', false);
    press('Enter', true);
    press('s', true);
    press('Escape', false);
    const synthetic = ['run', 'save', 'escape'].filter((s) => this.shortcutsSeen.has(s));

    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: SAMPLE_SQL } });
    this.status.set('Editor test done');
    return { loadBigDocMs, bigDocLines: 5000, typing, completion, syntheticShortcuts: synthetic };
  }

  protected async runAll(): Promise<Record<string, unknown>> {
    if (this.params.loadOnly) {
      let frames = 0;
      requestAnimationFrame(() => frames++);
      const load = await this.load();
      return { page: 'editor-grid', params: { ...this.params }, framesSeen: frames, load };
    }
    try {
      const frameFired = await Promise.race([
        nextFrame().then(() => true),
        new Promise<false>((r) => setTimeout(() => r(false), 2000)),
      ]);
      if (!frameFired) {
        throw new Error('requestAnimationFrame is not firing (window hidden or screen locked?)');
      }
      const load = await this.load();
      await stage('rows loaded');
      const scroll = await this.scrollTest();
      await stage('scroll test done');
      const editor = await this.editorTest();
      const report = {
        page: 'editor-grid',
        params: { ...this.params },
        userAgent: navigator.userAgent,
        devicePixelRatio: window.devicePixelRatio,
        viewport: [window.innerWidth, window.innerHeight],
        load,
        scroll,
        editor,
      };
      this.report.set(report);
      return report;
    } catch (err) {
      const report = { page: 'editor-grid', error: String(err) };
      this.report.set(report);
      return report;
    }
  }

  private async loadFromTauri(): Promise<LoadResult> {
    const grid = this.grid();
    const p = this.params;
    const t0 = performance.now();
    let firstRowsMs = -1;
    const { channel, consumer } = this.streams.open({
      onColumns: (_index, columns) => void grid.setColumns(columns),
      onBatch: async (rows) => {
        await grid.appendRows(rows);
        if (firstRowsMs < 0) {
          await frameOrTimeout();
          firstRowsMs = Math.round(performance.now() - t0);
        }
      },
    });
    await invoke<number>('ipc_bench_start', {
      spec: { rows: p.rows, columns: p.columns, maxText: 120 },
      limits: { credits: p.credits },
      onEvent: channel,
    });
    expectSucceeded(await consumer.done);
    await frameOrTimeout();
    return {
      source: 'tauri',
      rows: grid.rowCount,
      firstRowsMs,
      allRowsMs: Math.round(performance.now() - t0),
    };
  }

  private async loadInBrowser(): Promise<LoadResult> {
    const grid = this.grid();
    const p = this.params;
    const t0 = performance.now();
    await grid.setColumns(browserColumns(p.columns));
    let firstRowsMs = -1;
    for (let start = 0; start < p.rows; start += 100) {
      const batch = Array.from({ length: Math.min(100, p.rows - start) }, (_, i) =>
        browserRow(start + i, p.columns),
      );
      await grid.appendRows(batch);
      if (firstRowsMs < 0) {
        await frameOrTimeout();
        firstRowsMs = Math.round(performance.now() - t0);
      }
    }
    await frameOrTimeout();
    return {
      source: 'browser',
      rows: grid.rowCount,
      firstRowsMs,
      allRowsMs: Math.round(performance.now() - t0),
    };
  }

  private logKey(line: string): void {
    this.keyLog.update((log) => [line, ...log].slice(0, 30));
  }
}
