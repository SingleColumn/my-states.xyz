import { createContext, useContext } from 'react'

export const editorFontSizeStorageKey = 'mic:notes-editor-font-size'

// Four steps for reading at, each with the leading that suits it: tighter
// where the line is short, looser where it is long. Medium is the default.
// The last three are for writing that will be shared as a picture: a whole
// 900-wide board shown 360 wide in a phone feed is drawn at 0.4 scale, so 40px
// and 48px text arrive at about 16px and 19px. They are the same setting, not
// a mode, and are kept in the browser like the others.
export const editorFontSizes = {
  small: { label: 'Small', fontSize: '17px', lineHeight: '25px' },
  medium: { label: 'Medium', fontSize: '19px', lineHeight: '30px' },
  large: { label: 'Large', fontSize: '21px', lineHeight: '34px' },
  xlarge: { label: 'Extra large', fontSize: '24px', lineHeight: '40px' },
  // Between Extra large and Social: for a passage that is just too long to fit
  // at 40px, at a cost of 4px of text size (about 1.6px in a phone feed).
  'social-compact': { label: 'Social compact', fontSize: '36px', lineHeight: '46px' },
  social: { label: 'Social', fontSize: '40px', lineHeight: '52px' },
  'social-large': { label: 'Social large', fontSize: '48px', lineHeight: '62px' },
} as const
export type EditorFontSize = keyof typeof editorFontSizes
export const defaultEditorFontSize: EditorFontSize = 'medium'

/**
 * The note's base text size -- the one the panel menu sets -- for the
 * right-click bar, which offers the same choice. The panel owns the value;
 * this carries it down to the bar, which is drawn outside the panel's own
 * tree and cannot be handed props.
 */
export interface NotesBaseTextSize {
  value: EditorFontSize
  choose(size: EditorFontSize): void
}

export const NotesBaseTextSizeContext = createContext<NotesBaseTextSize | null>(null)

export function useNotesBaseTextSize() {
  return useContext(NotesBaseTextSizeContext)
}
