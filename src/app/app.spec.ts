import { TestBed } from '@angular/core/testing';
import { App } from './app';
import { AppIpc } from './core/ipc/app.ipc';

describe('App', () => {
  async function render(ipc: Partial<AppIpc>) {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [{ provide: AppIpc, useValue: ipc }],
    }).compileComponents();
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('shows the backend version from IPC', async () => {
    const el = await render({ appVersion: async () => ({ name: 'cairn', version: '0.1.0' }) });
    expect(el.querySelector('[data-testid="backend-version"]')?.textContent).toContain(
      'cairn 0.1.0',
    );
  });

  it('reports an unavailable backend instead of hanging', async () => {
    const el = await render({ appVersion: () => Promise.reject(new Error('no ipc')) });
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('no ipc');
  });
});
