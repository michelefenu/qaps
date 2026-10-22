import { smokeChecks } from './smoke';

describe('smoke checks', () => {
  function host(): HTMLElement {
    const el = document.createElement('div');
    el.innerHTML = `<div class="shell" style="display: grid">
      <header></header><nav></nav><main><div class="cm-content"></div></main><footer></footer>
    </div>`;
    document.body.append(el);
    return el;
  }

  it('reports each check and passes only when all hold', async () => {
    const el = host();
    const checks = await smokeChecks({
      host: el,
      version: async () => ({ name: 'threshold-sql', version: '9.9.9' }),
      settings: async () => ({}),
      profiles: async () => [],
      history: async () => Promise.reject({ summary: 'no such table: query_history' }),
    });
    const byName = Object.fromEntries(checks.map((c) => [c.name, c]));
    expect(byName['backend answers']).toEqual({
      name: 'backend answers',
      ok: true,
      detail: '9.9.9',
    });
    expect(byName['shell regions rendered'].ok).toBe(true);
    expect(byName['component styles apply under the CSP'].ok).toBe(true);
    expect(byName['editor mounted'].ok).toBe(true);
    expect(byName['app database: settings'].ok).toBe(true);
    expect(byName['app database: history (schema v3)']).toMatchObject({
      ok: false,
      detail: 'no such table: query_history',
    });
    el.remove();
  });

  it('fails the CSP check when component styles did not apply (D027)', async () => {
    const el = host();
    el.querySelector<HTMLElement>('.shell')!.style.display = 'block';
    const checks = await smokeChecks({
      host: el,
      version: async () => ({ name: 'x', version: '1' }),
      settings: async () => ({}),
      profiles: async () => [],
      history: async () => [],
    });
    expect(checks.find((c) => c.name === 'component styles apply under the CSP')?.ok).toBe(false);
    el.remove();
  });
});
