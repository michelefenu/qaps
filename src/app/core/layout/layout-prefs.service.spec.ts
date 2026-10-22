import { TestBed } from '@angular/core/testing';
import { LayoutPrefsService, SIDEBAR_MAX, SIDEBAR_MIN } from './layout-prefs.service';

describe('LayoutPrefsService', () => {
  beforeEach(() => localStorage.clear());

  it('clamps and persists updates', () => {
    const prefs = TestBed.inject(LayoutPrefsService);
    prefs.update({ sidebarWidth: 10_000 });
    expect(prefs.prefs().sidebarWidth).toBe(SIDEBAR_MAX);
    prefs.update({ sidebarWidth: -5, editorFraction: 2 });
    expect(prefs.prefs().sidebarWidth).toBe(SIDEBAR_MIN);
    expect(prefs.prefs().editorFraction).toBeLessThan(1);
    expect(
      JSON.parse(localStorage.getItem('threshold.prefs') ?? '{}')['ui.layout'].sidebarWidth,
    ).toBe(SIDEBAR_MIN);
  });

  it('recovers from corrupt storage', () => {
    localStorage.setItem('threshold.prefs', '{not json');
    expect(TestBed.inject(LayoutPrefsService).prefs().sidebarWidth).toBe(260);
  });
});
