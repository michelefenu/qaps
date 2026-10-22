import { TestBed } from '@angular/core/testing';
import { ThemeService } from './theme.service';

describe('ThemeService', () => {
  beforeEach(() => localStorage.clear());

  function create(): ThemeService {
    const service = TestBed.inject(ThemeService);
    TestBed.tick();
    return service;
  }

  it('defaults to system and leaves the theme to CSS', () => {
    const theme = create();
    expect(theme.mode()).toBe('system');
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('sets and persists an explicit theme', () => {
    const theme = create();
    theme.set('dark');
    TestBed.tick();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(JSON.parse(localStorage.getItem('threshold.prefs')!)['ui.theme']).toBe('dark');
    theme.set('system');
    TestBed.tick();
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('ignores unknown stored values', () => {
    localStorage.setItem('threshold.prefs', JSON.stringify({ 'ui.theme': 'neon' }));
    expect(create().mode()).toBe('system');
  });
});
