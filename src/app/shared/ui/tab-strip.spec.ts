import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TabItem, TabStrip } from './tab-strip';

@Component({
  imports: [TabStrip],
  template: `<app-tab-strip
    label="Query tabs"
    idPrefix="t"
    addLabel="New query tab"
    [tabs]="tabs()"
    [selected]="selected()"
    (selectedChange)="selected.set($event)"
    (closeTab)="closed.push($event)"
  />`,
})
class Host {
  readonly tabs = signal<TabItem[]>([
    { id: 'a', label: 'a.sql', closable: true },
    { id: 'b', label: 'b.sql', closable: true },
    { id: 'c', label: 'c.sql' },
  ]);
  readonly selected = signal('a');
  readonly closed: string[] = [];
}

describe('TabStrip', () => {
  function render() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const tabs = () => Array.from(el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const key = (target: HTMLElement, k: string) => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
      fixture.detectChanges();
    };
    return { fixture, el, tabs, key };
  }

  it('exposes one tab stop and ARIA wiring', () => {
    const { el, tabs } = render();
    expect(el.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe('Query tabs');
    expect(tabs().map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
    expect(tabs()[0].getAttribute('aria-controls')).toBe('t-panel-a');
    expect(el.querySelector('[aria-label="New query tab"]')).not.toBeNull();
  });

  it('moves and selects with arrows, wraps, and closes with Delete', () => {
    const { fixture, tabs, key } = render();
    key(tabs()[0], 'ArrowRight');
    expect(fixture.componentInstance.selected()).toBe('b');
    expect(document.activeElement).toBe(tabs()[1]);
    key(tabs()[1], 'End');
    expect(fixture.componentInstance.selected()).toBe('c');
    key(tabs()[2], 'ArrowRight');
    expect(fixture.componentInstance.selected()).toBe('a');
    key(tabs()[0], 'Delete');
    expect(fixture.componentInstance.closed).toEqual(['a']);
    key(tabs()[2], 'Delete');
    expect(fixture.componentInstance.closed).toEqual(['a']);
  });

  it('closes a closable tab on middle-click only', () => {
    const { fixture, el } = render();
    const tab = (i: number) => el.querySelectorAll<HTMLElement>('.tab')[i];
    const click = (target: HTMLElement, button: number) => {
      const down = new MouseEvent('mousedown', { button, bubbles: true, cancelable: true });
      target.dispatchEvent(down);
      target.dispatchEvent(new MouseEvent('auxclick', { button, bubbles: true }));
      fixture.detectChanges();
      return down.defaultPrevented;
    };
    expect(click(tab(1), 1)).toBe(true);
    expect(fixture.componentInstance.closed).toEqual(['b']);
    click(tab(0), 2); // right button
    click(tab(2), 1); // not closable
    expect(fixture.componentInstance.closed).toEqual(['b']);
  });
});
