import { Component, ElementRef, inject } from '@angular/core';
import { AgGridAngular } from 'ag-grid-angular';
import {
  CellClassParams,
  ClientSideRowModelApiModule,
  ClientSideRowModelModule,
  ColDef,
  GridApi,
  GridReadyEvent,
  ModuleRegistry,
  ScrollApiModule,
  themeQuartz,
  ValueFormatterParams,
} from 'ag-grid-community';
import { CellValue, ColumnInfo } from '../../core/ipc/cell-value';
import { cellClasses, cellText } from './cell-display';

ModuleRegistry.registerModules([
  ClientSideRowModelModule,
  ClientSideRowModelApiModule,
  ScrollApiModule,
]);

type Row = CellValue[];

/** Upper bound between flushes when requestAnimationFrame does not fire. */
const FLUSH_FALLBACK_MS = 250;

// Colours come from the design tokens, so the grid follows Light/Dark/System (D014).
const theme = themeQuartz.withParams({
  fontFamily: 'var(--font-ui)',
  fontSize: 12,
  spacing: 4,
  rowHeight: 26,
  headerHeight: 28,
  wrapperBorderRadius: 0,
  borderRadius: 0,
  backgroundColor: 'var(--surface-1)',
  foregroundColor: 'var(--text)',
  headerBackgroundColor: 'var(--surface-2)',
  headerTextColor: 'var(--text)',
  borderColor: 'var(--border)',
  accentColor: 'var(--accent)',
  rowHoverColor: 'var(--surface-2)',
  selectedRowBackgroundColor: 'var(--selection)',
  browserColorScheme: 'inherit',
});

/**
 * Virtualised result grid (AG Grid Community). Rows are appended in batches: incoming
 * batches are buffered and applied once per animation frame (or after
 * `FLUSH_FALLBACK_MS` when frames stop, e.g. hidden window or locked screen, so the
 * stream and the MySQL connection never stall on rendering), and each `appendRows`
 * promise resolves after its rows were applied, so stream acks follow rendering.
 */
@Component({
  selector: 'app-results-grid',
  imports: [AgGridAngular],
  template: `<ag-grid-angular
    class="grid"
    [theme]="theme"
    [columnDefs]="columnDefs"
    [rowData]="[]"
    [suppressFieldDotNotation]="true"
    [animateRows]="false"
    (gridReady)="onGridReady($event)"
  />`,
  styleUrl: './results-grid.scss',
})
export class ResultsGrid {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly theme = theme;
  protected columnDefs: ColDef<Row>[] = [];

  private api: GridApi<Row> | null = null;
  private readonly ready: Promise<GridApi<Row>>;
  private resolveReady!: (api: GridApi<Row>) => void;
  private pending: Row[] = [];
  private waiters: (() => void)[] = [];
  private frame: number | null = null;
  private fallback: ReturnType<typeof setTimeout> | null = null;
  private count = 0;

  constructor() {
    this.ready = new Promise((resolve) => (this.resolveReady = resolve));
  }

  get rowCount(): number {
    return this.count;
  }

  protected onGridReady(event: GridReadyEvent<Row>): void {
    this.api = event.api;
    this.resolveReady(event.api);
  }

  async setColumns(columns: ColumnInfo[]): Promise<void> {
    const api = await this.ready;
    this.cancelFrame();
    this.pending = [];
    this.flushWaiters();
    this.count = 0;
    this.columnDefs = columns.map((column, index) => ({
      colId: String(index),
      headerName: column.name,
      headerTooltip: `${column.dbType}${column.unsigned ? ' UNSIGNED' : ''}`,
      valueGetter: (p) => p.data?.[index],
      valueFormatter: (p: ValueFormatterParams<Row, CellValue>) =>
        p.value ? cellText(p.value) : '',
      cellClass: (p: CellClassParams<Row, CellValue>) => (p.value ? cellClasses(p.value) : []),
      sortable: false,
      resizable: true,
      width: 160,
    }));
    api.setGridOption('columnDefs', this.columnDefs);
    api.setGridOption('rowData', []);
  }

  /** Queues rows; resolves once they are part of the grid. */
  appendRows(rows: Row[]): Promise<void> {
    for (const row of rows) this.pending.push(row);
    const applied = new Promise<void>((resolve) => this.waiters.push(resolve));
    if (this.frame === null) {
      this.frame = requestAnimationFrame(() => this.flush());
      this.fallback = setTimeout(() => this.flush(), FLUSH_FALLBACK_MS);
    }
    return applied;
  }

  /**
   * The vertically scrolling body element, for scroll measurements. Found by geometry
   * rather than class name, which changes between AG Grid versions.
   */
  viewport(): HTMLElement | null {
    let best: HTMLElement | null = null;
    for (const el of this.host.nativeElement.querySelectorAll<HTMLElement>('*')) {
      const overflow = el.scrollHeight - el.clientHeight;
      if (overflow > 0 && overflow > (best ? best.scrollHeight - best.clientHeight : 0)) best = el;
    }
    return best;
  }

  ensureIndexVisible(index: number): void {
    this.api?.ensureIndexVisible(index, 'top');
  }

  private flush(): void {
    this.cancelFrame();
    if (this.api && this.pending.length > 0) {
      this.api.applyTransaction({ add: this.pending });
      this.count += this.pending.length;
      this.pending = [];
    }
    this.flushWaiters();
  }

  private flushWaiters(): void {
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach((resolve) => resolve());
  }

  private cancelFrame(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    if (this.fallback !== null) clearTimeout(this.fallback);
    this.frame = null;
    this.fallback = null;
  }
}
