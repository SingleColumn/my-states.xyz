import type { PanelContent } from './types'

/**
 * How the layout chooser names a panel so two of the same type can be told
 * apart: a note's title or opening words, the pictures' collection, the
 * music's track or playlist. Read from what is already in the page, and
 * shown only there: nothing here is sent anywhere or logged.
 */
export interface LayoutLabelSources {
  notes: { notes: ReadonlyArray<{ id: string; title: string }>; getNoteMarkdown(panelId: string): string }
}

const EXCERPT_LENGTH = 48

function excerpt(markdown: string): string | null {
  const line = markdown.split('\n').map((text) => text.replace(/^[#>*\-\s\d.]+/, '').replace(/[*_`~[\]]/g, '').trim()).find(Boolean)
  if (!line) return null
  return line.length > EXCERPT_LENGTH ? `${line.slice(0, EXCERPT_LENGTH - 1).trimEnd()}…` : line
}

export function layoutPanelLabel(content: PanelContent, panelId: string, sources: LayoutLabelSources): string {
  switch (content.type) {
    case 'notes': {
      const note = sources.notes.notes.find((candidate) => candidate.id === content.config.activeNoteId)
      const title = note?.title.trim()
      if (title) return title
      let markdown = ''
      try { markdown = sources.notes.getNoteMarkdown(panelId) } catch { /* not open here: no excerpt */ }
      return excerpt(markdown) ?? 'Untitled writing'
    }
    case 'slideshow': {
      const { folderName, imageSource } = content.config
      if (folderName?.trim()) return folderName.trim()
      if (imageSource.type === 'curated') return imageSource.collectionSlug
      if (imageSource.type === 'bundled') return imageSource.collectionId
      if (imageSource.type === 'session-assets') return 'Your pictures'
      return 'No pictures chosen'
    }
    case 'spotify':
      return content.config.track?.name?.trim() || content.config.playlist?.name?.trim() || 'No music chosen'
    default:
      return 'Panel'
  }
}
