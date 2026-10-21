import { Component, ElementRef, inject, input, OnDestroy, OnInit, output } from '@angular/core';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { MySQL, sql } from '@codemirror/lang-sql';
import {
  bracketMatching,
  defaultHighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { EditorState, Prec } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';

/** Editor shortcuts reported to the host (see UX_SPEC §6, D010). */
export type EditorShortcut = 'run' | 'save' | 'escape';

/**
 * CodeMirror 6 SQL editor (MySQL dialect): line numbers, highlighting, bracket
 * matching, keyword completion. `Mod` is Cmd on macOS and Ctrl elsewhere.
 */
@Component({
  selector: 'app-sql-editor',
  template: '',
  styles: `
    :host {
      display: block;
      min-height: 0;
      overflow: hidden;
      border: 1px solid #d0d4da;
    }
  `,
})
export class SqlEditor implements OnInit, OnDestroy {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly initialDoc = input('');
  /** Mod-Enter: the selection if non-empty, otherwise the whole document. */
  readonly run = output<string>();
  readonly save = output<string>();
  readonly shortcut = output<EditorShortcut>();

  private view: EditorView | null = null;

  ngOnInit(): void {
    const appKeymap = keymap.of([
      {
        key: 'Mod-Enter',
        preventDefault: true,
        run: (view) => {
          const { from, to } = view.state.selection.main;
          this.shortcut.emit('run');
          this.run.emit(from === to ? view.state.doc.toString() : view.state.sliceDoc(from, to));
          return true;
        },
      },
      {
        key: 'Mod-s',
        preventDefault: true,
        run: (view) => {
          this.shortcut.emit('save');
          this.save.emit(view.state.doc.toString());
          return true;
        },
      },
      {
        // Observe only: CodeMirror still closes completion etc. Esc never stops a query.
        key: 'Escape',
        run: () => {
          this.shortcut.emit('escape');
          return false;
        },
      },
    ]);

    this.view = new EditorView({
      parent: this.host.nativeElement,
      state: EditorState.create({
        doc: this.initialDoc(),
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          history(),
          drawSelection(),
          indentOnInput(),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          bracketMatching(),
          closeBrackets(),
          autocompletion(),
          highlightActiveLine(),
          sql({ dialect: MySQL, upperCaseKeywords: true }),
          Prec.highest(appKeymap),
          keymap.of([
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...historyKeymap,
            ...completionKeymap,
          ]),
          EditorView.contentAttributes.of({ 'aria-label': 'SQL editor' }),
          EditorView.theme({
            '&': { height: '100%', fontSize: '13px' },
            '.cm-scroller': {
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            },
          }),
        ],
      }),
    });
  }

  ngOnDestroy(): void {
    this.view?.destroy();
    this.view = null;
  }

  focus(): void {
    this.view?.focus();
  }

  get editorView(): EditorView | null {
    return this.view;
  }
}
