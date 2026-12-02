import 'react'

declare global {
  interface ImportMetaEnv {
    readonly DEV: boolean
    readonly VITE_LOCAL_ORIGIN?: string
    readonly VITE_ENABLE_PANEL_REPORT?: string
    readonly VITE_IMAGE_COLLECTIONS_BASE_URL?: string
    readonly VITE_POSTHOG_HOST: string
    readonly VITE_POSTHOG_INTERNAL_TESTER?: string
    readonly VITE_POSTHOG_PROJECT_TOKEN: string
    readonly VITE_TLDRAW_LICENSE_KEY?: string
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv
  }

  interface FileSystemHandlePermissionDescriptor {
    mode?: 'read' | 'readwrite'
  }

  interface FileSystemHandle {
    readonly kind: 'file' | 'directory'
    readonly name: string
    queryPermission?(descriptor?: FileSystemHandlePermissionDescriptor): Promise<PermissionState>
    requestPermission?(descriptor?: FileSystemHandlePermissionDescriptor): Promise<PermissionState>
  }

  interface FileSystemFileHandle extends FileSystemHandle {
    readonly kind: 'file'
    getFile(): Promise<File>
  }

  interface FileSystemDirectoryHandle extends FileSystemHandle {
    readonly kind: 'directory'
    entries(): AsyncIterableIterator<[string, FileSystemDirectoryHandle | FileSystemFileHandle]>
  }

  interface Window {
    /** The canvas as data and its verbs as commands; see canvasApi.ts. Present while the canvas is mounted. */
    myStates?: import('./canvasApi').CanvasApi
    /** Development builds only: the grouped presentation helper, for browser tests. See App.tsx. */
    __presentation?: {
      prepare(changes: import('./presentationPublication').PresentationChange[], meta?: import('tldraw').JsonValue | null): import('./presentationPublication').PreparedPresentation
      publishPrepared(prepared: import('./presentationPublication').PreparedPresentation, name: string): import('./presentationPublication').PresentationResult
      publish(changes: import('./presentationPublication').PresentationChange[], meta?: import('tldraw').JsonValue | null, name?: string, overrides?: Partial<import('./presentationPublication').PresentationRuntime>): import('./presentationPublication').PresentationResult
      safety(): import('./canvasSafety').CanvasSafety
      /** The app's own panel commands (development builds only). */
      commands(): Record<string, (...args: never[]) => unknown> | null
      amendHere(panelId: string, render: () => void, measure: (currentHeight: number) => number | undefined): import('./presentationAmendment').MeasuredHeightResult
      restoration: typeof import('./presentationRestoration') & {
        readHere(): import('./presentationRestoration').RestorationRead
        panelsHere(): import('./presentationRestoration').RestorablePanel[]
        activeFullScreenHere(): string | null
        initialiseHere(state: import('./presentationRestoration').PresentationRestorationState): void
        observeHere(listener: (read: import('./presentationRestoration').RestorationRead) => void): () => void
        startProjectionHere(boardId: string, onWriteFailed?: (failure: import('./presentationRestoration').ProjectionFailure) => void): () => void
      }
    }
    showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>
    onSpotifyIframeApiReady?: (api: import('./spotifyEmbed').SpotifyIFrameApi) => void
    instgrm?: {
      Embeds: {
        process(): void
      }
    }
  }

}

declare module 'react' {
  interface InputHTMLAttributes<T> extends HTMLAttributes<T> {
    webkitdirectory?: string
    directory?: string
  }
}
