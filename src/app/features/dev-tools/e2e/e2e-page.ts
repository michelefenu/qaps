import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { invoke } from '@tauri-apps/api/core';
import { AppError } from '../../../core/errors/app-error';
import { DEFAULT_PROFILE, ProfileInput, ProfilesIpc } from '../../../core/ipc/profiles.ipc';
import { DraftsIpc } from '../../../core/ipc/drafts.ipc';
import { ExplorerIpc } from '../../../core/ipc/explorer.ipc';
import { SettingsIpc } from '../../../core/ipc/settings.ipc';

interface Step {
  name: string;
  ok: boolean;
  detail?: unknown;
}

/**
 * Dev-only end-to-end check of the profile/settings IPC (B10), run by
 * `THRESHOLD_E2E=1` with the `ipc-bench` feature. Uses the real keychain and SQLite.
 */
@Component({
  selector: 'app-e2e-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<main style="padding: 16px; font-family: var(--font-mono); font-size: 12px">
    <h1 style="font-size: 14px">IPC end-to-end</h1>
    @for (s of steps(); track $index) {
      <div>{{ s.ok ? '✓' : '✗' }} {{ s.name }}</div>
    }
  </main>`,
})
export class E2ePage implements OnInit {
  private readonly profiles = inject(ProfilesIpc);
  private readonly settings = inject(SettingsIpc);
  private readonly explorer = inject(ExplorerIpc);
  private readonly drafts = inject(DraftsIpc);
  private readonly route = inject(ActivatedRoute);
  protected readonly steps = signal<Step[]>([]);

  async ngOnInit(): Promise<void> {
    if (this.route.snapshot.queryParamMap.get('auto') !== '1') return;
    let report: unknown;
    try {
      report = { page: 'e2e', steps: await this.run() };
    } catch (err) {
      report = { page: 'e2e', steps: this.steps(), error: err };
    }
    await invoke('ipc_bench_report', { report });
  }

  private record(name: string, ok: boolean, detail?: unknown): void {
    this.steps.update((s) => [...s, { name, ok, detail }]);
  }

  private async expectError(
    name: string,
    p: Promise<unknown>,
    check: (e: AppError) => boolean,
  ): Promise<void> {
    try {
      await p;
      this.record(name, false, 'expected an error');
    } catch (err) {
      const e = err as AppError;
      this.record(name, check(e), { category: e.category, reason: e.reason, code: e.mysqlCode });
    }
  }

  private async run(): Promise<Step[]> {
    const env = (name: string) => invoke<string | null>('ipc_bench_env', { name });
    const [host, port, user, password] = await Promise.all([
      env('THRESHOLD_E2E_HOST'),
      env('THRESHOLD_E2E_PORT'),
      env('THRESHOLD_E2E_USER'),
      env('THRESHOLD_E2E_PASSWORD'),
    ]);
    const input: ProfileInput = {
      ...DEFAULT_PROFILE,
      name: `e2e ${Date.now()}`,
      environment: 'development',
      host: host ?? '127.0.0.1',
      port: Number(port ?? 33306),
      username: user ?? 'threshold_e2e',
      tlsMode: 'required',
      passwordStorage: 'keyring',
      connectTimeoutMs: 5_000,
    };

    const before = await this.profiles.list();
    const created = await this.profiles.create(input, password);
    try {
      await this.lifecycle(input, password, created.id, before.length);
    } finally {
      // Never leave test profiles behind, even when a step throws.
      await this.profiles.delete(created.id).catch(() => undefined);
    }
    return this.steps();
  }

  private async lifecycle(
    input: ProfileInput,
    password: string | null,
    id: string,
    countBefore: number,
  ): Promise<void> {
    const created = { ...input, id };
    const listed = await this.profiles.list();
    const mine = listed.find((p) => p.id === id);
    this.record('create (keyring)', mine?.name === input.name, id);
    this.record(
      'profile JSON has no password',
      !JSON.stringify(listed).includes(password ?? '\u0000'),
    );
    this.record('list contains it', listed.length === countBefore + 1 && mine !== undefined);

    const ok = await this.profiles.test(input, null, created.id);
    this.record(
      'test with saved keyring password',
      ok.currentUser.startsWith(`${input.username}@`) && ok.tlsCipher !== null,
      ok,
    );

    await this.expectError(
      'test with wrong typed password',
      this.profiles.test(input, 'wrong', created.id),
      (e) => e.category === 'authentication' && e.mysqlCode === 1045,
    );
    await this.expectError(
      'test refused port',
      this.profiles.test({ ...input, port: 1 }, null, null),
      (e) => e.category === 'connection' && e.reason === 'refused',
    );
    await this.expectError(
      'test verify_identity on self-signed',
      this.profiles.test({ ...input, tlsMode: 'verify_identity' }, null, created.id),
      (e) => e.category === 'tls',
    );
    await this.expectError(
      'create rejects bad host',
      this.profiles.create({ ...input, name: 'bad', host: 'a b' }, null),
      (e) => e.category === 'validation' && e.reason === 'host',
    );
    await this.expectError(
      'duplicate name rejected',
      this.profiles.create(input, null),
      (e) => e.category === 'validation' && e.reason === 'name',
    );

    const moved = await this.profiles.update(
      created.id,
      { ...input, name: `${input.name} (session)`, passwordStorage: 'session' },
      null,
    );
    this.record('update moves password to session', moved.passwordStorage === 'session');
    const viaSession = await this.profiles.test(moved, null, created.id);
    this.record(
      'test with session password',
      viaSession.currentUser.startsWith(`${input.username}@`),
    );

    // B11: explorer and sessions on the same profile.
    const facts = await this.explorer.open(id);
    this.record('explorer open', facts.currentUser.startsWith(`${input.username}@`), facts);
    const schemas = await this.explorer.schemas(id);
    this.record(
      'explorer schemas',
      schemas.items.some((s) => s.name === 'threshold_test' && !s.system),
      schemas,
    );
    const tables = await this.explorer.tables(id, 'threshold_test');
    this.record(
      'explorer tables + view',
      tables.items.some((t) => t.name === 'codec_values' && t.kind === 'table') &&
        tables.items.some((t) => t.name === 'codec_ids' && t.kind === 'view'),
      tables,
    );
    const columns = await this.explorer.columns(id, 'threshold_test', 'codec_values');
    this.record(
      'explorer columns',
      columns.items[0]?.name === 'id' &&
        columns.items[0]?.key === 'PRI' &&
        columns.items.length === 20,
    );
    const session = await this.explorer.sessionOpen(id);
    this.record(
      'session open',
      session.sessionId.length === 36 && session.connectionId !== facts.connectionId,
      session.sessionId,
    );
    this.record('session close', await this.explorer.sessionClose(session.sessionId));
    this.record(
      'closed session id is gone',
      !(await this.explorer.sessionClose(session.sessionId)),
    );

    // B12: a draft bound to the profile, unbound when the profile goes.
    const tabId = crypto.randomUUID();
    const sql = "SELECT 'é;' -- ✓\n";
    const draft = { tabId, title: 'query-e2e.sql', profileId: id, sql, position: 99 };
    const saved = await this.drafts.save(draft);
    this.record('draft save', saved.profileId === id && saved.sql === sql);
    await this.expectError(
      'oversized draft rejected',
      this.drafts.save({ ...draft, sql: 'x'.repeat(1024 * 1024 + 1) }),
      (e) => e.category === 'validation' && e.reason === 'sql',
    );

    const outcome = await this.profiles.delete(created.id);
    this.record('delete', outcome.deleted && !outcome.secretError, outcome);
    await this.expectError(
      'explorer closed with the profile',
      this.explorer.schemas(id),
      (e) => e.reason === 'not_connected',
    );
    await this.expectError(
      'password gone after delete',
      this.profiles.test(input, null, created.id),
      (e) => e.category === 'authentication',
    );
    const kept = (await this.drafts.list()).find((d) => d.tabId === tabId);
    this.record(
      'draft kept, unbound after profile delete',
      kept?.sql === sql && kept.profileId === null,
    );
    this.record('draft delete', await this.drafts.delete(tabId));

    const after = await this.profiles.list();
    this.record('list back to previous size', after.length === countBefore);

    await this.settings.set('e2e.check', { at: Date.now() });
    const all = await this.settings.getAll();
    this.record('settings round trip', typeof all['e2e.check'] === 'object');
  }
}
