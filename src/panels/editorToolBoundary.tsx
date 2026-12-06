import { Component, type ComponentType, type ReactNode } from 'react'

/**
 * Keeps a failure in one of the editor's own tools (the Writing toolbar, the
 * formatting and link tooltips, the insert menu) inside that tool.
 *
 * These render inside the Writing panel. Without a boundary, an exception in
 * any of them unmounts the panel's whole content: tldraw replaces the shape
 * with its error box, the note's editor and its focus vanish, and the panel is
 * left selected, so the next Backspace or Delete removes the panel (P2F). With
 * it, the failing tool simply stops showing; the note and its writing stay.
 */
class ToolBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}

/** The editor's tool views take no props (they read the editor from context). */
export function containedTool(Tool: ComponentType): () => ReactNode {
  function Contained() {
    return <ToolBoundary><Tool /></ToolBoundary>
  }
  Contained.displayName = `Contained(${Tool.displayName ?? Tool.name})`
  return Contained
}
