import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  OnDestroy,
  OnInit,
  output,
} from '@angular/core';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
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
import { NameSource, schemaCompletionSource } from './schema-completion';
import { EditorState, Extension, Prec } from '@codemirror/state';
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
  // Text colour, not the operator colour: that is 3.8:1 on accent-soft in Light (B18).
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--accent-soft)',
    color: 'var(--text)',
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

/** Text to run: the selection if non-empty, otherwise the whole document. */
export interface RunRequest {
  sql: string;
  /** Editor line (1-based) where `sql` starts, for messages that cite lines. */
  firstLine: number;
}

/**
 * CodeMirror 6 SQL editor (MySQL dialect): line numbers, highlighting, bracket
 * matching, keyword completion. `Mod` is Cmd on macOS and Ctrl elsewhere.
 *
 * One view serves several documents: `load(key, text)` swaps in that key's editor
 * state, so each query tab keeps its own undo history, selection and scroll position.
 */
@Component({
  selector: 'app-sql-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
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
  /** Table/column names for completion (B22); `null` = keywords only. */
  readonly names = input<NameSource | null>(null);
  /** Mod-Enter: the selection if non-empty, otherwise the whole document. */
  readonly run = output<RunRequest>();
  /** Mod-Shift-Enter: the same text, run to a CSV file (B28). */
  readonly runToFile = output<RunRequest>();
  readonly save = output<string>();
  readonly shortcut = output<EditorShortcut>();
  /** Every edit of the current document (not emitted by `load`). */
  readonly docChange = output<string>();

  private view: EditorView | null = null;
  private extensions: Extension[] = [];
  private currentKey: string | null = null;
  private readonly states = new Map<string, EditorState>();

  ngOnInit(): void {
    const appKeymap = keymap.of([
      {
        key: 'Mod-Enter',
        preventDefault: true,
        run: () => {
          this.shortcut.emit('run');
          this.run.emit(this.runRequest());
          return true;
        },
      },
      {
        key: 'Mod-Shift-Enter',
        preventDefault: true,
        run: () => {
          this.runToFile.emit(this.runRequest());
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

    // Built once: CodeMirror matches async results to their source by identity, so a
    // new function per lookup made every table/column result arrive "stale" and vanish.
    const schemaSource = schemaCompletionSource(() => this.names());

    this.extensions = [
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
      // Next to lang-sql's keyword completion, not instead of it (B22).
      EditorState.languageData.of(() => [{ autocomplete: schemaSource }]),
      Prec.highest(appKeymap),
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...completionKeymap]),
      EditorView.contentAttributes.of({ 'aria-label': 'SQL editor' }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) this.docChange.emit(update.state.doc.toString());
      }),
      editorTheme,
    ];
    this.view = new EditorView({
      parent: this.host.nativeElement,
      state: EditorState.create({ doc: this.initialDoc(), extensions: this.extensions }),
    });
  }

  ngOnDestroy(): void {
    this.view?.destroy();
    this.view = null;
  }

  /**
   * Shows document `key`. Its earlier state is reused when its text still equals `text`;
   * otherwise a fresh state starts from `text`.
   */
  load(key: string, text: string): void {
    const view = this.view;
    if (!view || key === this.currentKey) return;
    if (this.currentKey !== null) {
      // A completion popup belongs to the moment, not to the stored document.
      closeCompletion(view);
      this.states.set(this.currentKey, view.state);
    }
    const cached = this.states.get(key);
    view.setState(
      cached && cached.doc.toString() === text
        ? cached
        : EditorState.create({ doc: text, extensions: this.extensions }),
    );
    this.currentKey = key;
  }

  /** Drops a closed document's state. */
  forget(key: string): void {
    this.states.delete(key);
    if (key === this.currentKey) this.currentKey = null;
  }

  /** The selection if non-empty, otherwise the whole document. */
  runRequest(): RunRequest {
    const state = this.view?.state;
    if (!state) return { sql: '', firstLine: 1 };
    const { from, to } = state.selection.main;
    if (from === to) return { sql: state.doc.toString(), firstLine: 1 };
    return { sql: state.sliceDoc(from, to), firstLine: state.doc.lineAt(from).number };
  }

  focus(): void {
    this.view?.focus();
  }

  get editorView(): EditorView | null {
    return this.view;
  }
}
