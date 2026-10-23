import { TestBed } from '@angular/core/testing';
import { ActivityBar, SidebarView } from './activity-bar';

describe('ActivityBar', () => {
  function render(view: SidebarView = 'connections', collapsed = false) {
    const fixture = TestBed.createComponent(ActivityBar);
    fixture.componentRef.setInput('view', view);
    fixture.componentRef.setInput('collapsed', collapsed);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const buttons = () => Array.from(el.querySelectorAll<HTMLButtonElement>('button'));
    return { fixture, el, buttons };
  }

  it('is a vertical toolbar with the views on top and the actions below', () => {
    const { el, buttons } = render();
    expect(el.getAttribute('role')).toBe('toolbar');
    expect(el.getAttribute('aria-orientation')).toBe('vertical');
    expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual([
      'Connections (click or Ctrl+B to hide the sidebar)',
      'History',
      'Keyboard shortcuts (Ctrl+/)',
      'Settings',
    ]);
    expect(buttons().map((b) => b.getAttribute('aria-pressed'))).toEqual([
      'true',
      'false',
      null,
      null,
    ]);
  });

  it('shows no view as pressed while the sidebar is hidden', () => {
    const { buttons } = render('history', true);
    expect(buttons().map((b) => b.getAttribute('aria-pressed'))).toEqual([
      'false',
      'false',
      null,
      null,
    ]);
  });

  it('keeps one tab stop and moves with the arrows, Home and End', () => {
    const { fixture, el, buttons } = render();
    const press = (key: string) => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      fixture.detectChanges();
    };
    expect(buttons().map((b) => b.tabIndex)).toEqual([0, -1, -1, -1]);
    buttons()[0].focus();
    press('ArrowDown');
    expect(document.activeElement).toBe(buttons()[1]);
    press('End');
    expect(document.activeElement).toBe(buttons()[3]);
    press('ArrowDown');
    expect(document.activeElement).toBe(buttons()[3]);
    press('Home');
    expect(document.activeElement).toBe(buttons()[0]);
    press('ArrowUp');
    expect(document.activeElement).toBe(buttons()[0]);
    press('End');
    expect(buttons().map((b) => b.tabIndex)).toEqual([-1, -1, -1, 0]);
    expect(el.contains(document.activeElement)).toBe(true);
  });

  it('reports clicks', () => {
    const { fixture, buttons } = render();
    const seen: string[] = [];
    fixture.componentInstance.viewClick.subscribe((v) => seen.push(v));
    fixture.componentInstance.shortcuts.subscribe(() => seen.push('shortcuts'));
    fixture.componentInstance.settings.subscribe(() => seen.push('settings'));
    buttons().forEach((b) => b.click());
    expect(seen).toEqual(['connections', 'history', 'shortcuts', 'settings']);
  });
});
