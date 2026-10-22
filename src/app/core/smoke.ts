import { invoke } from '@tauri-apps/api/core';

export interface SmokeCheck {
  name: string;
  ok: boolean;
  detail?: unknown;
}

/** What the smoke run may call; real IPC in the app, fakes in specs. */
export interface SmokeDeps {
  host: HTMLElement;
  version: () => Promise<{ name: string; version: string }>;
  settings: () => Promise<unknown>;
  profiles: () => Promise<unknown[]>;
  history: () => Promise<unknown[]>;
}

/**
 * Self-checks of a packaged build (B20, D030), run only when the backend says a smoke
 * run was requested (`THRESHOLD_SMOKE_OUT`). They cover what the e2e page can't: the
 * installed app's own shell, its CSS under the real CSP (D027), bundled fonts, the
 * editor, and the app database (all migrations applied).
 */
export async function smokeChecks(deps: SmokeDeps): Promise<SmokeCheck[]> {
  const checks: SmokeCheck[] = [];
  const check = async (name: string, run: () => Promise<unknown> | unknown) => {
    try {
      const detail = await run();
      checks.push({ name, ok: detail !== false, detail: detail === true ? undefined : detail });
    } catch (err) {
      checks.push({
        name,
        ok: false,
        detail: String((err as { summary?: string }).summary ?? err),
      });
    }
  };
  await check('backend answers', async () => (await deps.version()).version);
  await check('shell regions rendered', () =>
    ['header', 'nav', 'main', 'footer'].every((tag) => deps.host.querySelector(tag) !== null),
  );
  await check('component styles apply under the CSP', () => {
    const shell = deps.host.querySelector<HTMLElement>('.shell');
    return shell !== null && getComputedStyle(shell).display === 'grid';
  });
  await check('runtime <style> elements apply', () => {
    const style = document.createElement('style');
    style.textContent = '.smoke-probe { width: 77px; }';
    const probe = document.createElement('div');
    probe.className = 'smoke-probe';
    document.head.append(style);
    document.body.append(probe);
    const width = getComputedStyle(probe).width;
    style.remove();
    probe.remove();
    return width === '77px' || width;
  });
  await check('bundled fonts load', async () => {
    await document.fonts.ready;
    // `fonts.check()` is true for families nobody declared, so look at the faces.
    const loaded = [...document.fonts]
      .filter((f) => f.status === 'loaded')
      .map((f) => f.family.replaceAll('"', ''));
    const want = ['Inter Variable', 'JetBrains Mono Variable'];
    return want.every((w) => loaded.includes(w)) || { loaded };
  });
  await check('editor mounted', () => deps.host.querySelector('.cm-content') !== null);
  await check('app database: settings', async () => (await deps.settings(), true));
  await check('app database: profiles', async () => Array.isArray(await deps.profiles()));
  await check('app database: history (schema v3)', async () => Array.isArray(await deps.history()));
  return checks;
}

/** In the app: runs the checks if requested and hands the report to the backend. */
export async function runSmokeIfRequested(deps: SmokeDeps): Promise<void> {
  let requested = false;
  try {
    requested = await invoke<boolean>('smoke_requested');
  } catch {
    // No backend (browser preview, tests): never a smoke run.
  }
  if (!requested) return;
  // Let the first render, fonts and the editor settle.
  await new Promise((r) => setTimeout(r, 500));
  const checks = await smokeChecks(deps);
  await invoke('smoke_report', {
    report: {
      ok: checks.every((c) => c.ok),
      platform: navigator.platform || navigator.userAgent,
      userAgent: navigator.userAgent,
      checks,
    },
  });
}
