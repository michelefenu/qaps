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
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { EditorState, Prec } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';

/** Syntax colours from the design tokens (Nur roles, D016), one style for Light and Dark. */
const sqlHighlight = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.operatorKeyword, tags.modifier],
    color: 'var(--syntax-keyword)',
    fontWeight: '600',
  },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--syntax-string)' },
  { tag: tags.number, color: 'var(--syntax-number)' },
  { tag: [tags.bool, tags.null, tags.atom], color: 'var(--syntax-constant)' },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: 'var(--syntax-comment)',
    fontStyle: 'italic',
  },
  { tag: [tags.operator, tags.punctuation], color: 'var(--syntax-operator)' },
  // lang-sql tags built-in functions (COUNT, NOW, ...) as standard names.
  {
    tag: [tags.standard(tags.name), tags.function(tags.variableName)],
    color: 'var(--syntax-function)',
  },
  { tag: [tags.typeName, tags.special(tags.name)], color: 'var(--syntax-type)' },
]);

const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: 'var(--font-size-md)',
    color: 'var(--text)',
    backgroundColor: 'var(--surface-1)',
  },
  // No ligatures: `>=` must stay two characters, exactly as typed.
  '.cm-scroller': { fontFamily: 'var(--font-mono)', fontVariantLigatures: 'none' },
  '.cm-content': { caretColor: 'var(--text)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--selection) !important',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--surface-1)',
    color: 'var(--text-muted)',
    borderRight: '1px solid var(--border)',
  },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--surface-2) 60%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--surface-2)', color: 'var(--text)' },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--accent-soft)',
    outline: '1px solid var(--accent)',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--surface-1)',
    color: 'var(--text)',
    border: '1px solid var(--border-strong)',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--accent-soft)',
    color: 'var(--text)',
  },
  '&.cm-focused': { outline: 'none' },
});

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
      border: 1px solid var(--border);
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
          syntaxHighlighting(sqlHighlight),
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
          editorTheme,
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
