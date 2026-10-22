import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Splitter } from './splitter';

@Component({
  imports: [Splitter],
  template: `<app-splitter
    label="Resize sidebar"
    controls="side"
    [value]="value()"
    [min]="200"
    [max]="480"
    (valueChange)="value.set($event)"
  />`,
})
class Host {
  readonly value = signal(260);
}

describe('Splitter', () => {
  it('is a focusable separator adjusted by keyboard within bounds', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const sep = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      '[role="separator"]',
    )!;
    const key = (k: string, shiftKey = false) => {
      sep.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true }));
      fixture.detectChanges();
    };
    expect(sep.getAttribute('tabindex')).toBe('0');
    expect(sep.getAttribute('aria-label')).toBe('Resize sidebar');
    expect(sep.getAttribute('aria-valuenow')).toBe('21');
    key('ArrowRight');
    expect(fixture.componentInstance.value()).toBe(276);
    key('ArrowLeft', true);
    expect(fixture.componentInstance.value()).toBe(212);
    key('ArrowLeft', true);
    expect(fixture.componentInstance.value()).toBe(200);
    key('End');
    expect(fixture.componentInstance.value()).toBe(480);
    expect(sep.getAttribute('aria-valuenow')).toBe('100');
  });
});
