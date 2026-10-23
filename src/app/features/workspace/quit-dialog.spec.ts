import { TestBed } from '@angular/core/testing';
import { AppDialog } from '../../shared/ui/dialog';
import { firstValueFrom } from 'rxjs';
import { hasRisks, QuitChoice, QuitDialog, QuitDialogData } from './quit-dialog';

describe('QuitDialog', () => {
  async function open(data: Partial<QuitDialogData>) {
    const ref = TestBed.inject(AppDialog).open<QuitDialog, QuitDialogData, QuitChoice>(QuitDialog, {
      label: 'Quit Threshold SQL?',
      data: { unsaved: [], running: [], transactions: [], saveAll: async () => null, ...data },
    });
    await new Promise((r) => setTimeout(r, 0));
    const el = document.querySelector('app-quit-dialog')!;
    const button = (label: string) =>
      Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;
    return { ref, el, button, closed: firstValueFrom(ref.closed) };
  }

  it('lists what would be lost and offers to save drafts first', async () => {
    const saveAll = vi.fn(async () => null);
    const d = await open({ unsaved: ['query-1.sql'], transactions: ['query-2.sql'], saveAll });
    expect(d.el.textContent).toContain('Unsaved tabs');
    expect(d.el.textContent).toContain('query-1.sql');
    expect(d.el.textContent).toContain('MySQL rolls back every change not yet committed');
    expect(d.el.textContent).not.toContain('Statements still running');
    d.button('Save drafts and quit').click();
    expect(await d.closed).toBe('save-and-quit');
    expect(saveAll).toHaveBeenCalledOnce();
  });

  it('stays open and says why when a draft cannot be saved', async () => {
    const d = await open({
      unsaved: ['query-1.sql'],
      saveAll: async () => 'query-1.sql was not saved.',
    });
    d.button('Save drafts and quit').click();
    await new Promise((r) => setTimeout(r, 0));
    TestBed.tick();
    expect(d.el.querySelector('[role="alert"]')?.textContent).toContain('was not saved');
    d.button('Cancel').click();
    expect(await d.closed).toBe('cancel');
  });

  it('offers a plain Quit when nothing is unsaved', async () => {
    const d = await open({ running: ['query-3.sql'] });
    expect(d.el.textContent).toContain('A write may or may not have completed');
    d.button('Quit').click();
    expect(await d.closed).toBe('quit');
  });

  it('knows when there is nothing at stake', () => {
    expect(hasRisks({ unsaved: [], running: [], transactions: [] })).toBe(false);
    expect(hasRisks({ unsaved: [], running: ['a'], transactions: [] })).toBe(true);
  });
});
