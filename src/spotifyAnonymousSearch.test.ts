// @vitest-environment jsdom
//
// Finding and choosing music, through this app's own catalog endpoint, which
// asks Spotify with the application's credentials. Nobody signs in: Spotify's
// own embedded player plays what is chosen.
import { describe, expect, it, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { PanelsState } from './AppState'
import type { Panel } from './types'

const catalog = vi.hoisted(() => ({
  searchCatalogPlaylists: vi.fn(),
  searchCatalogTracks: vi.fn(),
  fetchCuratedPlaylists: vi.fn(async (_ids: string[]): Promise<unknown[]> => []),
}))

vi.mock('./spotifyCatalog', () => catalog)

// With artwork already in hand, nothing sets off the lookup that fills it in,
// so most of these tests only exercise what they are about. The ones that are
// about that lookup hand in a playlist without a picture.
const heldPlaylist = { id: 'p0', uri: 'spotify:playlist:p0', name: 'Held', url: '', image: 'https://images.test/p0.jpg' }
const savedWithoutArtwork = { id: 's1', uri: 'spotify:playlist:s1', name: 'Saved Earlier', url: 'https://open.spotify.com/playlist/s1', image: null }

function panelsStub(playlist: { id: string; uri: string; name: string; url: string; image: string | null } = heldPlaylist) {
  const musicPanel = {
    id: 'panel_music',
    type: 'spotify',
    visible: true,
    focusView: false,
    config: { playlist },
  } as unknown as Panel<'spotify'>
  const updateConfig = vi.fn()
  const panels = {
    all: [musicPanel],
    isReady: true,
    get: (id: string) => (id === musicPanel.id ? musicPanel : undefined),
    updateConfig,
  } as unknown as PanelsState
  return { panels, updateConfig }
}

function playlistSummaries(names: string[]) {
  return names.map((name, index) => ({
    id: `${name}-${index}`,
    name,
    uri: `spotify:playlist:${name}`,
    url: `https://open.spotify.com/playlist/${name}`,
    image: null,
    owner: 'Someone',
    trackCount: 20,
  }))
}

/** A reply this test holds open, to be let go once something has overtaken it. */
function deferred<T>() {
  let release!: (value: T) => void
  const promise = new Promise<T>((resolve) => { release = resolve })
  return { promise, release }
}

async function mountSpotifyState(panels: PanelsState) {
  const { useSpotifyState } = await import('./spotifyState')
  return renderHook(() => useSpotifyState(null, panels))
}

// Loading the hook's module pulls in tldraw, which under a full parallel run can
// take longer than a single test is allowed. Without this the first test to
// run pays for the load inside its own clock, times out, and every hook it
// would have returned is null. Loaded once, before any test's clock starts.
beforeAll(async () => {
  await import('./spotifyState')
}, 120_000)

beforeEach(() => {
  catalog.searchCatalogPlaylists.mockReset()
  catalog.searchCatalogTracks.mockReset()
  catalog.fetchCuratedPlaylists.mockReset().mockResolvedValue([])
})

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('Searching Spotify', () => {
  it('asks this app\'s own endpoint', async () => {
    catalog.searchCatalogPlaylists.mockResolvedValue({ items: playlistSummaries(['Rain on Glass']), hasMore: false })
    const { panels } = panelsStub()
    const { result } = await mountSpotifyState(panels)

    await act(async () => { await result.current.searchPlaylists('rain') })

    expect(catalog.searchCatalogPlaylists).toHaveBeenCalledWith('rain', 0)
    expect(result.current.playlists.map((playlist) => playlist.name)).toEqual(['Rain on Glass'])
  })

  it('searches songs the same way', async () => {
    catalog.searchCatalogTracks.mockResolvedValue({
      items: [{ id: 't1', name: 'Xtal', uri: 'spotify:track:t1', url: '', image: null, artists: 'Aphex Twin', album: 'SAW 85-92', durationMs: 1000 }],
    })
    const { panels } = panelsStub()
    const { result } = await mountSpotifyState(panels)

    await act(async () => { await result.current.searchTracks('xtal') })

    expect(catalog.searchCatalogTracks).toHaveBeenCalled()
    expect(result.current.tracks.map((track) => track.name)).toEqual(['Xtal'])
  })

  // Spotify blanks entries in a page of playlist results, so a full page can
  // arrive nearly empty, and one more page is fetched straight away.
  it('fetches a second page when the first comes back thin', async () => {
    catalog.searchCatalogPlaylists
      .mockResolvedValueOnce({ items: playlistSummaries(['One', 'Two']), hasMore: true })
      .mockResolvedValueOnce({ items: playlistSummaries(['Three']), hasMore: false })
    const { panels } = panelsStub()
    const { result } = await mountSpotifyState(panels)

    await act(async () => { await result.current.searchPlaylists('rain') })

    expect(catalog.searchCatalogPlaylists).toHaveBeenNthCalledWith(2, 'rain', 10)
    expect(result.current.playlists).toHaveLength(3)
    expect(result.current.playlistsHaveMore).toBe(false)
  })

  it('drops a reply that a later search has already overtaken', async () => {
    const slow = deferred<unknown>()
    catalog.searchCatalogPlaylists
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce({ items: playlistSummaries(['Jazz Classics']), hasMore: false })
    const { panels } = panelsStub()
    const { result } = await mountSpotifyState(panels)

    let firstSearch!: Promise<void>
    await act(async () => { firstSearch = result.current.searchPlaylists('jaz') })
    await act(async () => { await result.current.searchPlaylists('jazz') })

    await act(async () => {
      slow.release({ items: playlistSummaries(['Jazzy Nonsense']), hasMore: false })
      await firstSearch
    })

    expect(result.current.playlists.map((playlist) => playlist.name)).toEqual(['Jazz Classics'])
  })

  it('does not refill a list that was cleared while it was still asking', async () => {
    const slow = deferred<unknown>()
    catalog.searchCatalogPlaylists.mockReturnValueOnce(slow.promise)
    const { panels } = panelsStub()
    const { result } = await mountSpotifyState(panels)

    let search!: Promise<void>
    await act(async () => { search = result.current.searchPlaylists('jazz') })
    act(() => { result.current.clearSearchResults() })
    await act(async () => {
      slow.release({ items: playlistSummaries(['Too Late']), hasMore: false })
      await search
    })

    expect(result.current.playlists).toEqual([])
  })
})

describe('Choosing a playlist', () => {
  it('writes it to the panel', async () => {
    const { panels, updateConfig } = panelsStub()
    const { result } = await mountSpotifyState(panels)

    act(() => {
      result.current.selectPlaylist({
        id: 'p1', name: 'Rain on Glass', uri: 'spotify:playlist:p1', url: 'https://open.spotify.com/playlist/p1', image: null, owner: 'Someone', trackCount: 40,
      }, 'panel_music')
    })

    // Choosing a playlist also lets go of any song the board kept: one or the other.
    expect(updateConfig).toHaveBeenCalledWith('panel_music', {
      playlist: { id: 'p1', uri: 'spotify:playlist:p1', name: 'Rain on Glass', url: 'https://open.spotify.com/playlist/p1', image: null },
      track: null,
    }, { expandFromStartingHeight: true })
  })

  // A playlist reference is public metadata about a playlist. Nothing that
  // could identify a visitor, and nothing that could authorise anything, is
  // allowed into what a board keeps.
  it('keeps nothing but public metadata in what the board stores', async () => {
    const { panels, updateConfig } = panelsStub()
    const { result } = await mountSpotifyState(panels)

    act(() => {
      result.current.selectPlaylist({
        id: 'p1', name: 'Rain on Glass', uri: 'spotify:playlist:p1', url: '', image: null, owner: 'Someone', trackCount: 40,
      }, 'panel_music')
    })

    expect(Object.keys((updateConfig.mock.calls.at(-1) as unknown as [string, { playlist: object }])[1].playlist).sort())
      .toEqual(['id', 'image', 'name', 'uri', 'url'])
  })

  // A song is kept with the board like a playlist is, so it is still there
  // after a reload, and travels in an exported board. It replaces the playlist
  // rather than sitting beside it, or the panel would name both.
  it('keeps a chosen song in the panel, in place of its playlist', async () => {
    const { panels, updateConfig } = panelsStub()
    const { result } = await mountSpotifyState(panels)
    const song = { id: 't1', name: 'Xtal', uri: 'spotify:track:t1', url: '', image: null, artists: 'Aphex Twin', album: 'SAW 85-92', durationMs: 1000 }

    act(() => { result.current.selectTrack(song, 'panel_music') })
    expect(result.current.selectedTrack).toEqual(song)
    expect(updateConfig).toHaveBeenCalledWith('panel_music', {
      playlist: { id: null, uri: null, name: null, url: null },
      track: song,
    }, { expandFromStartingHeight: true })

    // Letting go of the picked song (a cleared search) is not a choice, and
    // leaves the saved one alone.
    updateConfig.mockClear()
    act(() => { result.current.selectTrack(null) })
    expect(result.current.selectedTrack).toBeNull()
    expect(updateConfig).not.toHaveBeenCalled()
  })

  // Found in review: a song chosen first outranks the panel's playlist wherever
  // the panel decides what is chosen. Left in place, the panel kept describing
  // the song after a playlist was picked.
  it('lets the most recent choice win: a playlist chosen after a song replaces it', async () => {
    const { panels, updateConfig } = panelsStub()
    const { result } = await mountSpotifyState(panels)
    const song = { id: 't1', name: 'Xtal', uri: 'spotify:track:t1', url: '', image: null, artists: 'Aphex Twin', album: 'SAW 85-92', durationMs: 1000 }

    act(() => { result.current.selectTrack(song) })
    expect(result.current.selectedTrack).toEqual(song)

    act(() => {
      result.current.selectPlaylist({
        id: 'p1', name: 'Rain on Glass', uri: 'spotify:playlist:p1', url: '', image: null, owner: 'Someone', trackCount: 40,
      }, 'panel_music')
    })

    expect(result.current.selectedTrack).toBeNull()
    expect(updateConfig).toHaveBeenLastCalledWith('panel_music', expect.objectContaining({ playlist: expect.objectContaining({ id: 'p1' }), track: null }), { expandFromStartingHeight: true })
  })

  it('lets a song chosen after a playlist take over', async () => {
    const { panels } = panelsStub()
    const { result } = await mountSpotifyState(panels)
    const song = { id: 't1', name: 'Xtal', uri: 'spotify:track:t1', url: '', image: null, artists: 'Aphex Twin', album: 'SAW 85-92', durationMs: 1000 }

    act(() => {
      result.current.selectPlaylist({
        id: 'p1', name: 'Rain on Glass', uri: 'spotify:playlist:p1', url: '', image: null, owner: 'Someone', trackCount: 40,
      }, 'panel_music')
    })
    act(() => { result.current.selectTrack(song) })

    expect(result.current.selectedTrack).toEqual(song)
  })
})

// A playlist saved before the panel showed artwork, or arriving with an
// imported board, has a name and no picture, and the panel looks the picture
// up once.
describe('Looking up the artwork of a saved playlist', () => {
  it('asks the app\'s catalog', async () => {
    catalog.fetchCuratedPlaylists.mockResolvedValue([{ ...playlistSummaries(['Saved Earlier'])[0], id: 's1', image: 'https://images.test/s1.jpg' }])
    const { panels, updateConfig } = panelsStub(savedWithoutArtwork)
    await mountSpotifyState(panels)
    await act(async () => {})

    expect(catalog.fetchCuratedPlaylists).toHaveBeenCalledWith(['s1'])
    // The app filling in a picture is not the person's choice, so it is not history.
    expect(updateConfig).toHaveBeenCalledWith('panel_music', { playlist: expect.objectContaining({ id: 's1', image: 'https://images.test/s1.jpg' }) }, { history: 'ignore' })
  })
})

describe('Choosing a playlist from a Spotify link', () => {
  it('looks the playlist up through the catalog and chooses it', async () => {
    catalog.fetchCuratedPlaylists.mockResolvedValue([{ ...playlistSummaries(['Linked'])[0], id: 'abc123' }])
    const { panels, updateConfig } = panelsStub()
    const { result } = await mountSpotifyState(panels)

    await act(async () => { await result.current.loadPlaylistFromUrl('https://open.spotify.com/playlist/abc123', 'panel_music') })

    expect(catalog.fetchCuratedPlaylists).toHaveBeenCalledWith(['abc123'])
    expect(updateConfig).toHaveBeenCalledWith('panel_music', expect.objectContaining({ playlist: expect.objectContaining({ id: 'abc123' }), track: null }), { expandFromStartingHeight: true })
  })

  it('chooses nothing when the panel it was for has gone by the time Spotify answers (Step 4: another board opened)', async () => {
    catalog.fetchCuratedPlaylists.mockResolvedValue([{ ...playlistSummaries(['Linked'])[0], id: 'abc123' }])
    const { panels, updateConfig } = panelsStub()
    const { result } = await mountSpotifyState(panels)
    // The board now open has a Music panel of its own, under another id.
    await act(async () => { await result.current.loadPlaylistFromUrl('https://open.spotify.com/playlist/abc123', 'panel_from_the_other_board') })
    expect(updateConfig).not.toHaveBeenCalled()
  })

  it('says so when the link is not a playlist link', async () => {
    const { panels } = panelsStub()
    const { result } = await mountSpotifyState(panels)
    await expect(result.current.loadPlaylistFromUrl('https://open.spotify.com/track/t1')).rejects.toThrow('valid Spotify playlist')
  })

  it('says so when Spotify will not describe the playlist', async () => {
    catalog.fetchCuratedPlaylists.mockResolvedValue([])
    const { panels, updateConfig } = panelsStub()
    const { result } = await mountSpotifyState(panels)
    await expect(result.current.loadPlaylistFromUrl('spotify:playlist:hidden')).rejects.toThrow('could not find')
    expect(updateConfig).not.toHaveBeenCalled()
  })
})

describe('Choosing music: the latest choice stands (Step 4)', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => { resolve = done })
    return { promise, resolve }
  }
  const summaryFor = (id: string) => ({ ...playlistSummaries([id])[0], id })
  async function mountWith(board: { id: string } | null, panels: PanelsState) {
    const { useSpotifyState } = await import('./spotifyState')
    return renderHook((props: { board: { id: string } | null; panels: PanelsState }) => useSpotifyState(props.board as never, props.panels), { initialProps: { board, panels } })
  }
  const chosenIds = (updateConfig: ReturnType<typeof vi.fn>) => updateConfig.mock.calls.map((call) => (call[1] as { playlist?: { id?: string } }).playlist?.id)

  it('an earlier link answering after a later one does not replace it', async () => {
    const a = deferred<ReturnType<typeof summaryFor>[]>()
    const b = deferred<ReturnType<typeof summaryFor>[]>()
    catalog.fetchCuratedPlaylists.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    const { panels, updateConfig } = panelsStub()
    const { result } = await mountWith({ id: 'board_a' }, panels)
    let first!: Promise<void>
    let second!: Promise<void>
    act(() => { first = result.current.loadPlaylistFromUrl('https://open.spotify.com/playlist/aaa', 'panel_music') })
    act(() => { second = result.current.loadPlaylistFromUrl('https://open.spotify.com/playlist/bbb', 'panel_music') })
    await act(async () => { b.resolve([summaryFor('bbb')]); await second })
    await act(async () => { a.resolve([summaryFor('aaa')]); await first })
    expect(chosenIds(updateConfig)).toEqual(['bbb'])
  })

  it('a pending link is overtaken by a choice from the results, by clearing the music, and by a stopped canvas', async () => {
    for (const overtake of ['choice', 'clear'] as const) {
      const a = deferred<ReturnType<typeof summaryFor>[]>()
      catalog.fetchCuratedPlaylists.mockReturnValueOnce(a.promise)
      const { panels, updateConfig } = panelsStub()
      const { result } = await mountWith({ id: 'board_a' }, panels)
      let pending!: Promise<void>
      act(() => { pending = result.current.loadPlaylistFromUrl('https://open.spotify.com/playlist/aaa', 'panel_music') })
      act(() => {
        if (overtake === 'choice') result.current.selectPlaylist(summaryFor('ccc'), 'panel_music')
        else result.current.removeMusic('panel_music')
      })
      await act(async () => { a.resolve([summaryFor('aaa')]); await pending })
      expect(chosenIds(updateConfig)).not.toContain('aaa')
    }
    const safety = await import('./canvasSafety')
    try {
      safety.enterUnsafeCanvasMode(null, 'test', false)
      const { panels, updateConfig } = panelsStub()
      const { result } = await mountWith({ id: 'board_a' }, panels)
      act(() => { result.current.selectPlaylist(summaryFor('ddd'), 'panel_music') })
      expect(updateConfig).not.toHaveBeenCalled()
    } finally {
      safety.resetCanvasSafetyForTests()
    }
  })

  it('a link answering after another board was opened and this one opened again, or after the panel was deleted and the deletion undone, is dropped', async () => {
    for (const change of ['board', 'panel'] as const) {
      const a = deferred<ReturnType<typeof summaryFor>[]>()
      catalog.fetchCuratedPlaylists.mockReturnValueOnce(a.promise)
      const { panels, updateConfig } = panelsStub()
      const without = { ...panels, all: [], get: () => undefined } as unknown as PanelsState
      const { result, rerender } = await mountWith({ id: 'board_a' }, panels)
      let pending!: Promise<void>
      act(() => { pending = result.current.loadPlaylistFromUrl('https://open.spotify.com/playlist/aaa', 'panel_music') })
      if (change === 'board') {
        rerender({ board: { id: 'board_b' }, panels })
        rerender({ board: { id: 'board_a' }, panels })
      } else {
        rerender({ board: { id: 'board_a' }, panels: without })
        rerender({ board: { id: 'board_a' }, panels })
      }
      await act(async () => { a.resolve([summaryFor('aaa')]); await pending })
      expect(updateConfig).not.toHaveBeenCalled()
    }
  })
})
