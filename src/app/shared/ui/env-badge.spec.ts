import { TestBed } from '@angular/core/testing';
import { EnvBadge, Environment } from './env-badge';

describe('EnvBadge', () => {
  function render(env: Environment, name?: string, compact = false) {
    const fixture = TestBed.createComponent(EnvBadge);
    fixture.componentRef.setInput('env', env);
    if (name) fixture.componentRef.setInput('name', name);
    fixture.componentRef.setInput('compact', compact);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('always shows the environment as text, not colour alone', () => {
    for (const [env, label] of [
      ['local', 'Local'],
      ['development', 'Development'],
      ['staging', 'Staging'],
      ['production', 'Production'],
    ] as const) {
      expect(render(env).textContent).toContain(label);
    }
  });

  it('shows the connection name and always fills production', () => {
    const el = render('production', 'db-prod');
    expect(el.textContent).toContain('db-prod');
    expect(el.classList).toContain('env-strong');
    expect(render('local').classList).not.toContain('env-strong');
  });

  it('uses compact text markers while retaining the full environment name for assistive technology', () => {
    for (const [env, marker, label] of [
      ['local', 'LOCAL', 'Local'],
      ['development', 'DEV', 'Development'],
      ['staging', 'STAGE', 'Staging'],
      ['production', 'PROD', 'Production'],
    ] as const) {
      const el = render(env, undefined, true);
      expect(el.classList).toContain('env-compact');
      expect(el.querySelector('.env-label')?.textContent).toBe(marker);
      expect(el.querySelector('.visually-hidden')?.textContent).toBe(label);
      expect(el.querySelector('app-icon')).toBeNull();
    }
    expect(render('production', undefined, true).classList).toContain('env-strong');
  });
});
