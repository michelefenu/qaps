import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { invoke } from '@tauri-apps/api/core';
import { CellValue } from '../../../core/ipc/cell-value';
import { expectSucceeded, RowStreamIpc } from '../../../core/ipc/row-stream';

/** Benchmark parameters; names match the `THRESHOLD_IPC_BENCH` query string. */
interface BenchParams {
  rows: number;
  columns: number;
  maxText: number;
  batchRows: number;
  batchBytes: number;
  credits: number;
  /** Simulated render cost per batch before the ack. */
  ackDelayMs: number;
}

interface BenchResult {
  params: BenchParams;
  userAgent: string;
  rows: number;
  batches: number;
  bytes: number;
  cells: number;
  nulls: number;
  wallMs: number;
  backendMs: number;
  rowsPerSec: number;
  mibPerSec: number;
  /** Chromium/WebView2 only. */
  jsHeapUsedMiB: number | null;
  /** Mirrors `commands::ipc_bench::MemorySummary` (RSS in MiB). */
  memory: Record<string, number> | null;
}

const DEFAULTS: BenchParams = {
  rows: 50_000,
  columns: 10,
  maxText: 200,
  batchRows: 100,
  batchBytes: 64 * 1024,
  credits: 16,
  ackDelayMs: 0,
};

/** Reports an autorun milestone to the backend watchdog log (best effort). */
const stage = (name: string) => invoke('ipc_bench_stage', { name }).catch(() => undefined);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function jsHeapUsedMiB(): number | null {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return memory ? memory.usedJSHeapSize / 2 ** 20 : null;
}

/** Dev-only IPC throughput page (B05). Requires the `ipc-bench` cargo feature. */
@Component({
  selector: 'app-ipc-bench',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  templateUrl: './ipc-bench.html',
  styleUrl: './ipc-bench.scss',
})
export class IpcBench implements OnInit {
  private readonly streams = inject(RowStreamIpc);
  private readonly route = inject(ActivatedRoute);

  protected readonly params: BenchParams = { ...DEFAULTS };
  protected readonly running = signal(false);
  protected readonly progress = signal(0);
  protected readonly result = signal<BenchResult | null>(null);
  protected readonly error = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    const query = this.route.snapshot.queryParamMap;
    for (const key of Object.keys(DEFAULTS) as (keyof BenchParams)[]) {
      const value = query.get(key);
      if (value !== null && !Number.isNaN(Number(value))) this.params[key] = Number(value);
    }
    if (query.get('auto') === '1') {
      await stage('ipc-bench started');
      const outcome = await this.run();
      await invoke('ipc_bench_report', { report: outcome });
    }
  }

  protected async run(): Promise<BenchResult | { error: string }> {
    const p = { ...this.params };
    this.running.set(true);
    this.result.set(null);
    this.error.set(null);
    this.progress.set(0);
    let rows = 0;
    let cells = 0;
    let nulls = 0;

    const { channel, consumer } = this.streams.open({
      onBatch: async (batch: CellValue[][]) => {
        // Touch every cell like a renderer would, without retaining rows.
        for (const r of batch) {
          for (const cell of r) {
            cells++;
            if (cell.t === 'null') nulls++;
          }
        }
        rows += batch.length;
        this.progress.set(rows);
        if (p.ackDelayMs > 0) await sleep(p.ackDelayMs);
      },
    });

    const started = performance.now();
    try {
      const streamId = await invoke<number>('ipc_bench_start', {
        spec: { rows: p.rows, columns: p.columns, maxText: p.maxText },
        limits: { batchRows: p.batchRows, batchBytes: p.batchBytes, credits: p.credits },
        onEvent: channel,
      });
      const summary = expectSucceeded(await consumer.done);
      const wallMs = performance.now() - started;
      const memory = await invoke<Record<string, number>>('ipc_bench_memory', { streamId });
      const result: BenchResult = {
        params: p,
        userAgent: navigator.userAgent,
        rows,
        batches: summary.batches,
        bytes: summary.bytes,
        cells,
        nulls,
        wallMs: Math.round(wallMs),
        backendMs: summary.elapsedMs,
        rowsPerSec: Math.round(rows / (wallMs / 1000)),
        mibPerSec: Math.round((summary.bytes / 2 ** 20 / (wallMs / 1000)) * 10) / 10,
        jsHeapUsedMiB: jsHeapUsedMiB(),
        memory,
      };
      this.result.set(result);
      return result;
    } catch (err) {
      const error = String(err);
      this.error.set(error);
      return { error };
    } finally {
      this.running.set(false);
    }
  }
}
