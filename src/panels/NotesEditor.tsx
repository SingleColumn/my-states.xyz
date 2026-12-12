import { useEffect, useMemo, useRef, type MutableRefObject } from 'react'
import { Editor, EditorStatus, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, rootCtx } from '@milkdown/core'
import { commonmark, imageSchema, linkAttr } from '@milkdown/preset-commonmark'
import { gfm } from '@milkdown/preset-gfm'
import { history } from '@milkdown/plugin-history'
import { clipboard } from '@milkdown/plugin-clipboard'
import { Plugin, PluginKey, Selection } from '@milkdown/prose/state'
import type { Node as ProseNode } from '@milkdown/prose/model'
import { Decoration, DecorationSet } from '@milkdown/prose/view'
import { $prose, $view, getMarkdown, replaceAll } from '@milkdown/utils'
import { ProsemirrorAdapterProvider, useNodeViewFactory, usePluginViewFactory } from '@prosemirror-adapter/react'
import type { NoteDocument } from '../types'
import { NotesEditorActionsContext, type NotesEditorActions } from './notesEditorActions'
import { formattingTooltip, NotesFormattingTooltip } from './NotesFormattingTooltip'
import { linkEditorTooltip, NotesLinkEditor, removeLinkCommand } from './NotesLinkEditor'
import { insertMenu, NotesInsertMenu } from './NotesInsertMenu'
import { configureUnderlineStringify, toggleUnderlineCommand, underlineKeymap, underlineRemark, underlineSchema } from './notesUnderline'
import { configureHighlightStringify, highlightInputRule, highlightKeymap, highlightRemark, highlightSchema, toggleHighlightCommand } from './notesHighlight'
import { configureTextStyleStringify, textStyleRemark, textStyleSchema, wholeFaceLeading } from './notesTextStyle'
import { pastePlainText } from './notesClipboard'
import { NotesWritingToolbar } from './NotesWritingToolbar'
import { configureImageSize, imageSizeRemark, lonePictureCentring, NotesImageView } from './notesImage'
import { notesDropCursor, notesPictureDrop } from './notesPictureDrop'
import '@milkdown/prose/view/style/prosemirror.css'
import { containedTool } from './editorToolBoundary'

// Each editor tool fails on its own, never taking the note with it (editorToolBoundary.tsx).
const ContainedFormattingTooltip = containedTool(NotesFormattingTooltip)
const ContainedInsertMenu = containedTool(NotesInsertMenu)
const ContainedLinkEditor = containedTool(NotesLinkEditor)
const ContainedWritingToolbar = containedTool(NotesWritingToolbar)

/**
 * The writing surface: Milkdown (ProseMirror + remark) mounted by hand into
 * a ref. The note goes in once, when the editor is created -- as its
 * structured document when the note has one, as Markdown otherwise -- and
 * every edit comes back out through `onChange` as the document, which is
 * what the store keeps. Its Markdown, which the exports and bundles need,
 * is derived through the handle given to `onHandle`, only when something
 * asks for it.
 *
 * The parent keys this component on the note id, so a change of note is a
 * fresh mount rather than a value swap; that keeps the caret and the undo
 * history for the note being left from leaking into the one being opened.
 *
 * The adapter provider is what lets floating UI (the formatting tooltip)
 * be a React component while ProseMirror owns its lifecycle. It renders
 * those components itself, as portals from its own position in the tree,
 * so anything they must read through React context has to be provided
 * *above* it -- hence the actions live here and not in the inner component
 * that creates the editor.
 */
export function NotesEditor(props: NotesEditorProps) {
  const editorRef = useRef<Editor>()
  const keyHandlers = useRef(new Set<(event: KeyboardEvent) => boolean>())
  const emojiOpeners = useRef(new Set<() => void>())
  const linkEditorOpeners = useRef(new Set<() => void>())
  const actions = useMemo<NotesEditorActions>(() => ({
    run: (action) => { editorRef.current?.action(action) },
    addKeyHandler: (handler) => {
      keyHandlers.current.add(handler)
      return () => { keyHandlers.current.delete(handler) }
    },
    openEmojiList: () => { for (const open of emojiOpeners.current) open() },
    registerEmojiOpener: (open: () => void) => {
      emojiOpeners.current.add(open)
      return () => { emojiOpeners.current.delete(open) }
    },
    openLinkEditor: () => { for (const open of linkEditorOpeners.current) open() },
    registerLinkEditorOpener: (open: () => void) => {
      linkEditorOpeners.current.add(open)
      return () => { linkEditorOpeners.current.delete(open) }
    },
  }), [])
  return (
    <NotesEditorActionsContext.Provider value={actions}>
      <ProsemirrorAdapterProvider>
        <NotesEditorInner {...props} editorRef={editorRef} keyHandlers={keyHandlers} />
      </ProsemirrorAdapterProvider>
    </NotesEditorActionsContext.Provider>
  )
}

interface NotesEditorProps {
  markdown: string
  document: NoteDocument | undefined
  placeholder: string
  /** The note can be read and scrolled but not changed, and shows no caret. */
  readOnly?: boolean
  /**
   * Where the writing tools are drawn. The panel owns the element so the
   * toolbar can sit above the note's title rather than inside the text, and
   * the editor fills it with a plugin view so it re-reads the document on
   * every keystroke.
   */
  toolbarHost: MutableRefObject<HTMLElement | null>
  /**
   * Every edit: the document as it now stands, what the footer counts, and
   * the note's name, which is the text of its first line.
   */
  onChange: (document: NoteDocument, stats: NoteStats, title: string) => void
  /**
   * The editor, once it is ready, for the few things the panel around it
   * has to ask of it. Called with null as the editor goes, which is also
   * the store's cue to take its Markdown one last time.
   */
  onHandle: (handle: NotesEditorHandle | null) => void
}

export interface NotesEditorHandle {
  /** The note as Markdown, derived now. */
  getMarkdown(): string
  /** A read-only snapshot for the separate animation renderer. */
  getDocument(): NoteDocument
  /** Puts the caret at the start of the document -- where the title leads. */
  focusStart(): void
  /**
   * Renames the note by rewriting its first line, which is what names it.
   * A rename is an edit to the writing now, not a change to a record beside
   * it: a name written only to the record would last until the next
   * keystroke, when it is derived from that line again.
   */
  setTitle(title: string): void
  /** Replaces the document when the command surface supplies new Markdown. */
  setMarkdown(markdown: string): void
}

/** What the panel's footer reports, counted from the document, not its Markdown. */
export interface NoteStats {
  characters: number
  words: number
}

/**
 * The note's name: the text of its first line, which is what the writer put
 * at the top of the page. A first line that is a heading gives its words
 * without the `#`, since the name is the writing, not its Markdown.
 *
 * An empty first line -- a note not started yet, or one that opens with a
 * picture -- leaves the name empty, and whatever shows it says "Untitled
 * note" in its place.
 */
export function noteTitleFromDoc(doc: ProseNode) {
  const first = doc.firstChild
  return first && firstBlockCanName(first) ? first.textContent.trim() : ''
}

/**
 * The version written into every stored document. Bump it when the editor
 * schema can no longer read documents written before the change; older
 * documents are then read from their Markdown instead.
 */
export const NOTE_DOCUMENT_SCHEMA_VERSION = 1

/**
 * A stored document is preferred over the Markdown unless this local flag
 * turns it off -- a way to check what the Markdown alone gives back, since
 * that is what a board bundle carries.
 */
function prefersMarkdown() {
  try {
    return window.localStorage.getItem('mic:notes-load-from-markdown') === 'true'
  } catch {
    return false
  }
}

function NotesEditorInner({ markdown, document: noteDocument, placeholder, readOnly = false, toolbarHost, onChange, onHandle, editorRef, keyHandlers }: NotesEditorProps & {
  editorRef: MutableRefObject<Editor | undefined>
  keyHandlers: MutableRefObject<Set<(event: KeyboardEvent) => boolean>>
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const pluginViewFactory = usePluginViewFactory()
  const nodeViewFactory = useNodeViewFactory()
  // The callback is read through a ref so a new closure from the parent
  // does not recreate the editor (which would drop the caret mid-sentence).
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const handleRef = useRef(onHandle)
  handleRef.current = onHandle
  // Read through a ref for the same reason: changing it must not recreate the
  // editor, which would lose the place the note was scrolled to.
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly

  useEffect(() => {
    const ready = editorRef.current
    if (ready?.status !== EditorStatus.Created) return
    // ProseMirror asks `editable` again on any update, and an empty one is
    // enough to make it take the contenteditable attribute off the text.
    ready.action((ctx) => ctx.get(editorViewCtx).setProps({}))
  }, [readOnly, editorRef])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    // Milkdown mounts into the element it is given and takes it apart again
    // on destroy, which is asynchronous. React can start the next effect --
    // StrictMode does it on every mount -- before that teardown finishes, so
    // a shared host would end up with two editors in it. Each editor gets
    // its own mount element instead, removed synchronously on cleanup.
    const mount = document.createElement('div')
    mount.className = 'notes-editor-mount'
    host.appendChild(mount)

    const storedDocument = noteDocument && noteDocument.schemaVersion === NOTE_DOCUMENT_SCHEMA_VERSION && !prefersMarkdown() ? noteDocument.doc : null
    const make = (fromDocument: boolean) => Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, mount)
        ctx.set(defaultValueCtx, fromDocument && storedDocument ? { type: 'json', value: storedDocument as never } : markdown)
        // The class the theme's prose rules already target; ProseMirror puts
        // it on the contenteditable itself, so the writing surface is styled
        // like the previous editor's content area was.
        ctx.set(editorViewOptionsCtx, {
          attributes: { class: 'notes-editor-content' },
          editable: () => !readOnlyRef.current,
          handlePaste: (view, event) => {
            const data = event.clipboardData
            if (!data) return false
            const html = data.getData('text/html')
            const text = data.getData('text/plain')
            // ProseMirror tags copies from this editor so its own formatting
            // can survive a round trip. Outside HTML is page styling, not a
            // request to color or format the note.
            if (html.includes('data-pm-slice') || !text) return false
            event.preventDefault()
            pastePlainText(view, text)
            return true
          },
        })
        // A class, not a title: the mark's own attributes are spread after
        // these and its null title would blank one out.
        ctx.set(linkAttr.key, () => ({ class: 'notes-link' }))
        configureUnderlineStringify(ctx)
        configureHighlightStringify(ctx)
        configureTextStyleStringify(ctx)
        configureImageSize(ctx)
        // The tooltip is rendered on the body (see NotesFormattingTooltip
        // for why), so its React portal goes there too.
        ctx.set(formattingTooltip.key, {
          view: pluginViewFactory({ component: ContainedFormattingTooltip, root: () => document.body }),
        })
        ctx.set(insertMenu.key, {
          view: pluginViewFactory({ component: ContainedInsertMenu, root: () => document.body }),
        })
        ctx.set(linkEditorTooltip.key, {
          view: pluginViewFactory({ component: ContainedLinkEditor, root: () => document.body }),
        })
      })
      .use(commonmark)
      .use(gfm)
      .use(history)
      .use(clipboard)
      .use(underlineRemark)
      .use(imageSizeRemark)
      .use(lonePictureCentring)
      .use($view(imageSchema.node, () => nodeViewFactory({ component: NotesImageView, as: 'span' })))
      .use(underlineSchema)
      .use(toggleUnderlineCommand)
      .use(underlineKeymap)
      .use(highlightRemark)
      .use(highlightSchema)
      .use(toggleHighlightCommand)
      .use(highlightKeymap)
      .use(highlightInputRule)
      .use(textStyleRemark)
      .use(textStyleSchema)
      .use(wholeFaceLeading)
      .use(changeReporter((doc, stats, title) => onChangeRef.current({ schemaVersion: NOTE_DOCUMENT_SCHEMA_VERSION, doc: doc.toJSON() as Record<string, unknown> }, stats, title)))
      .use(titleFirstLine())
      .use(placeholderPlugin(placeholder))
      .use(floatingKeys(keyHandlers))
      .use(writingToolbar(pluginViewFactory({ component: ContainedWritingToolbar, root: () => toolbarHost.current ?? document.body })))
      .use(linkOpener)
      .use(removeLinkCommand)
      .use(formattingTooltip)
      .use(linkEditorTooltip)
      .use(insertMenu)
      .use(notesPictureDrop)
      .use(notesDropCursor)

    const offerHandle = () => {
      const ready = editorRef.current
      if (ready?.status !== EditorStatus.Created) return
      handleRef.current({
        getMarkdown: () => ready.action((ctx) => {
          const doc = ctx.get(editorViewCtx).state.doc
          return withoutSyntheticNamingLine(getMarkdown()(ctx), doc)
        }),
        getDocument: () => ready.action((ctx) => ({ schemaVersion: NOTE_DOCUMENT_SCHEMA_VERSION, doc: ctx.get(editorViewCtx).state.doc.toJSON() as Record<string, unknown> })),
        focusStart: () => ready.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          view.dispatch(view.state.tr.setSelection(Selection.atStart(view.state.doc)).scrollIntoView())
          view.focus()
        }),
        setTitle: (title) => ready.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          const { state } = view
          let first = state.doc.firstChild
          let transaction = state.tr
          if (!first || !firstBlockCanName(first)) {
            first = state.schema.nodes.paragraph.create()
            transaction = transaction.insert(0, first)
          }
          // The first block's content, between its own open and close.
          const from = 1
          const to = first.nodeSize - 1
          const named = title.trim()
          view.dispatch(named
            ? transaction.replaceWith(from, to, state.schema.text(named))
            : transaction.delete(from, to))
        }),
        setMarkdown: (nextMarkdown) => ready.action(replaceAll(nextMarkdown)),
      })
    }

    /**
     * Puts the note's naming line in place as it opens.
     *
     * `titleFirstLine` repairs the document through `appendTransaction`,
     * which runs on transactions and not on the state the editor is built
     * with. A note stored with a list, a quotation or an embed at the top --
     * which is how such a note is stored, since its empty naming line is not
     * written to the Markdown -- would therefore open with that block first:
     * drawn as the title by the `:first-child` styling, with no line to be
     * named on, until some later keystroke inserted one and moved the name
     * out from under the writer.
     *
     * Runs before the handle is offered, so a rename waiting on this editor
     * lands on a line that can hold a name rather than on the list that was
     * standing first.
     *
     * Dispatched rather than patched in place, so the change reporter hears
     * it: the note's name and its stored document come right in the same
     * board the document does.
     */
    const settleFirstLine = () => {
      const ready = editorRef.current
      if (ready?.status !== EditorStatus.Created) return
      ready.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const first = view.state.doc.firstChild
        if (first && firstBlockCanName(first)) return
        view.dispatch(view.state.tr
          .insert(0, view.state.schema.nodes.paragraph.create())
          .setMeta('addToHistory', false))
      })
    }
    let editor = make(true)
    editorRef.current = editor
    void editor.create().then(() => { settleFirstLine(); offerHandle() }).catch(async (error: unknown) => {
      // A stored document the current schema cannot read (a node type gone,
      // an attribute changed) is not the end of the note: the Markdown
      // written beside it is what it looked like, so the note opens from
      // that and the next edit writes a fresh document.
      if (!storedDocument) throw error
      console.warn('The stored note document could not be read; opening it from its Markdown instead.', error)
      // The failed editor is not destroyed: Milkdown's destroy waits for a
      // creation still under way to finish, and this one never will, so it
      // would wait forever and the note would never open. It drew nothing
      // (the document is read before the view is made); the mount is
      // cleared anyway, so the Markdown editor starts on an empty one.
      mount.replaceChildren()
      editor = make(false)
      editorRef.current = editor
      await editor.create()
      settleFirstLine()
      offerHandle()
    })

    return () => {
      // Withdrawn while the editor can still be asked, so the store can take
      // the Markdown for anything typed since the last save.
      handleRef.current(null)
      editorRef.current = undefined
      void editor.destroy()
      mount.remove()
    }
    // `markdown` is the initial value only; `placeholder` is fixed text; the
    // factory is stable for the life of the adapter provider.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return <div ref={hostRef} className="notes-rich-editor" />
}

/**
 * Hands every edit to the store in the same tick as the edit.
 *
 * Reporting synchronously rather than on a timer is deliberate: the flush
 * the app runs when the tab is hidden or the page is left can only save what
 * the store has already heard, so anything still sitting in a debounce would
 * be lost. Milkdown's own listener plugin waits 200ms and cancels on
 * destroy, which is exactly that hole.
 *
 * What is reported is cheap to take: about 0.4ms for the document and 0.1ms
 * for the counts on a 20,000-word note. Its Markdown is not -- around 80ms
 * on the same note -- so that is left until something asks for it.
 */
function changeReporter(report: (doc: ProseNode, stats: NoteStats, title: string) => void) {
  return $prose(() => new Plugin({
    key: new PluginKey('NOTES_CHANGE_REPORTER'),
    view: () => ({
      update(view, prevState) {
        const { doc } = view.state
        if (prevState.doc.eq(doc)) return
        // Counting the prose rather than the Markdown source also drops the
        // old count's habit of inflating itself with syntax.
        const text = doc.textBetween(0, doc.content.size, NEWLINE, ' ')
        report(doc, { characters: text.length, words: text.match(/\S+/g)?.length ?? 0 }, noteTitleFromDoc(doc))
      },
    }),
  }))
}

const NEWLINE = String.fromCharCode(10)

/**
 * Opens a link when a modifier is held, as editors that are also writing
 * surfaces do: a plain click has to stay free to put the caret inside the
 * link, or its text could never be edited.
 *
 * Holding the modifier also says so, by putting a class on the editor that
 * gives links a pointer cursor -- otherwise the only way to learn that a
 * link can be opened at all is to be told. Shift is included because the
 * browser opens a link on Shift+click whatever we do, and it is better for
 * that to arrive here, where it can be opened without an opener, than to
 * happen behind the editor's back.
 */
const linkOpener = $prose(() => new Plugin({
  key: new PluginKey('NOTES_LINK_OPENER'),
  props: {
    // ProseMirror's own gesture for Ctrl+click (Cmd on a Mac) is to select
    // the node under the pointer, which drew a box around whatever sentence
    // was clicked. Here that modifier means "open the link", so the gesture
    // is claimed and the box never appears. Plain clicks still select an
    // embed, and Shift still extends the selection.
    handleClick(_view, _pos, event) {
      return event.ctrlKey || event.metaKey
    },
    // handleDOMEvents, not handleClick, for the opening itself: ProseMirror
    // routes a Shift+click to extending the selection and never offers it
    // as a click.
    handleDOMEvents: {
      click(view, event) {
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey) return false
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
        const link = at && view.state.doc.nodeAt(at.pos)?.marks.find((mark) => mark.type.name === 'link')
        const href = link ? link.attrs.href as string : undefined
        if (!href) return false
        event.preventDefault()
        // No opener and no referrer: the note is the writer's, not the
        // destination's business.
        window.open(href, '_blank', 'noopener,noreferrer')
        return true
      },
    },
  },
  view(view) {
    const armed = (event: KeyboardEvent) => {
      view.dom.classList.toggle('is-link-armed', event.ctrlKey || event.metaKey || event.shiftKey)
    }
    const disarm = () => view.dom.classList.remove('is-link-armed')
    window.addEventListener('keydown', armed)
    window.addEventListener('keyup', armed)
    window.addEventListener('blur', disarm)
    return {
      destroy() {
        window.removeEventListener('keydown', armed)
        window.removeEventListener('keyup', armed)
        window.removeEventListener('blur', disarm)
      },
    }
  },
}))

/**
 * Draws the writing tools into the element the panel set aside for them.
 * A plugin view rather than a component so the toolbar sees every
 * transaction, which is what lets it say what the caret is sitting in.
 */
function writingToolbar(view: NonNullable<Plugin['spec']['view']>) {
  return $prose(() => new Plugin({ key: new PluginKey('NOTES_WRITING_TOOLBAR'), view }))
}

/**
 * Lets floating UI answer a key before the editor's own keymap does. Plugins
 * added with `$prose` sit ahead of Milkdown's keymap in the plugin order,
 * so a handler that claims Enter here keeps it from splitting the paragraph.
 */
function floatingKeys(handlers: MutableRefObject<Set<(event: KeyboardEvent) => boolean>>) {
  return $prose(() => new Plugin({
    key: new PluginKey('NOTES_FLOATING_KEYS'),
    props: {
      handleKeyDown: (_view, event) => {
        for (const handler of handlers.current) {
          if (handler(event)) return true
        }
        return false
      },
    },
  }))
}

/**
 * Takes the empty naming line off the front of a note's Markdown.
 *
 * `titleFirstLine` puts an empty line above a note that starts with a list,
 * a quotation or an embed, so the note has somewhere to be named. Markdown
 * has no way to write an empty paragraph, and remark falls back to `<br />`
 * -- which would put a line of HTML at the top of every such note, in the
 * file an export saves, in the board bundle and in the archive.
 *
 * So the document keeps the line and the Markdown does not mention it. A
 * note read back from that Markdown starts with its list again and is given
 * the line again on load, which is the state it was in when it was written:
 * the round trip holds.
 */
function withoutSyntheticNamingLine(markdown: string, doc: ProseNode) {
  const first = doc.firstChild
  const second = doc.childCount > 1 ? doc.child(1) : null
  if (!first || first.content.size > 0 || !second || firstBlockCanName(second)) return markdown
  return markdown.replace(/^<br \/>\n\n/, '')
}

/**
 * The block types that can name a note: the ones made of a line of text.
 * A heading is here because the writer can make the first line one, and
 * because that is what a note migrated from a title of its own carries.
 */
const CAN_NAME_A_NOTE = new Set(['paragraph', 'heading'])

/**
 * A text block can name the note when it is empty (the reserved naming line)
 * or contains actual text. An image-only paragraph is a text block in the
 * schema, but replacing its content would delete the image.
 */
function firstBlockCanName(block: ProseNode) {
  if (!CAN_NAME_A_NOTE.has(block.type.name)) return false
  return block.content.size === 0 || block.textContent.trim() !== ''
}

/**
 * Keeps the note's first line a line of text.
 *
 * The note is named by its first line, so the name is only as good as what
 * that line can hold. A bullet, a quote, a table or an embedded panel at
 * the top leaves the note with a name made of nothing -- in the picker, in
 * the file name an export is saved under and in the path an archive stores
 * it at. It is also where the title styling lands, so a first line that is
 * a list draws a bulleted title.
 *
 * Anything else is moved down rather than changed: an empty line is put
 * above it, the writing is untouched, and the note has somewhere to be
 * named. Nothing is destroyed to satisfy this, which is why the fix is an
 * insertion and never a conversion -- a picture or an embed turned into a
 * paragraph would be a way to lose work by dropping something in the wrong
 * place.
 *
 * Marks are left alone. A writer who bolds half the title has a title that
 * still reads as one and still names the note; taking the bold away again
 * would be editing their writing to no end.
 */
function titleFirstLine() {
  return $prose(() => new Plugin({
    key: new PluginKey('NOTES_TITLE_FIRST_LINE'),
    appendTransaction: (_transactions, _oldState, newState) => {
      const first = newState.doc.firstChild
      if (first && firstBlockCanName(first)) return null
      // The inserted line becomes the first child, so the next pass finds a
      // paragraph and this appends nothing: no loop.
      return newState.tr
        .insert(0, newState.schema.nodes.paragraph.create())
        .setMeta('addToHistory', false)
    },
  }))
}

/**
 * Shows the hint on an empty note. ProseMirror has no placeholder of its
 * own, so this marks the single empty paragraph with the text and the
 * stylesheet draws it with `::before`; the document itself is untouched.
 */
function placeholderPlugin(text: string) {
  return $prose(() => new Plugin({
    key: new PluginKey('NOTES_PLACEHOLDER'),
    props: {
      decorations(state) {
        const { doc } = state
        const only = doc.childCount === 1 ? doc.firstChild : null
        if (!only || !only.isTextblock || only.content.size > 0) return null
        return DecorationSet.create(doc, [
          Decoration.node(0, only.nodeSize, { class: 'is-empty', 'data-placeholder': text }),
        ])
      },
    },
  }))
}
