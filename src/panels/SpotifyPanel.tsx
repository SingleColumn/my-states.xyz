import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { usePostHog } from '@posthog/react'
import {
  ChevronsDownUp,
  Disc3,
  ExternalLink,
  RotateCcw,
  Search,
  Shuffle,
  X,
} from 'lucide-react'
import { useAppState } from '../AppState'
import { defaultSpotifyPlaylistReference } from '../storage'
import { debounce } from '../utils'
import type { DebouncedFunction } from '../utils'
import type { Panel } from '../types'
import type { SpotifyPlaylistSummary, SpotifyTrackSummary } from '../spotify'
import { fetchCuratedPlaylists } from '../spotifyCatalog'
import type { CuratedSpotifyPlaylist } from '../config/spotifyCuratedPlaylists'
import { getSessionSuggestions, shuffleSessionSuggestions } from '../spotifySuggestions'
import { PanelHeader, usePanelCommands, type FitExpectation } from '../PanelHeader'
import { useMomentView } from '../momentView'
import { usePanelSessionState } from '../panelSessionState'
import { musicPanelView, type MusicSearchState, type ReturnCheck } from './musicPanelView'
import { panelContentProps } from '../panelSurface'
import { SpotifyEmbedStrip } from './SpotifyEmbedStrip'
import { isPreviewNoticeHidden, previewNoticeVisit, SpotifyPreviewNotice } from './SpotifyPreviewNotice'

type SpotifySearchType = 'tracks' | 'playlists'

// Long enough that a typed word is one request rather than five, short enough
// that results feel like they are keeping up with the typing.
const searchDebounceMs = 300

// A single letter matches most of Spotify, so it costs a request to tell
// someone nothing. Two is where an answer starts to mean something.
const minSearchLength = 2

export function SpotifyPanel({ panelId }: { panelId: string }) {
  const posthog = usePostHog()
  const { spotify, boards, panels } = useAppState()
  const commands = usePanelCommands()
  const found = panels.get(panelId)
  const panel = found?.type === 'spotify' ? (found as Panel<'spotify'>) : undefined
  const panelPlaylist = panel?.config.playlist ?? defaultSpotifyPlaylistReference
  // Focus view keeps what someone glances at while they write or look at
  // images: Spotify's player at its smallest, and the music's name.
  const focusView = panel?.focusView === true
  const momentView = useMomentView()
  // The choices below are kept per panel rather than in this copy of it, so
  // they survive a switch between the canvas and Editor mode (see
  // panelSessionState).
  const [query, setQuery] = usePanelSessionState(panelId, 'query', '')
  // A playlist is what this panel is for: it plays behind the images for as
  // long as someone is looking at them, where a single song stops after three
  // minutes. Songs stay available, but finding a playlist is the default step.
  const [searchType, setSearchType] = usePanelSessionState<SpotifySearchType>(panelId, 'search-type', 'playlists')
  // Putting the search away is what brings the artwork out: the panel shows
  // one or the other, never both, and the choice is the person's to make.
  // Held in the board's presentation facts (presentationRestoration.ts), so
  // undo and redo bring the search and the panel's height back together.
  const searchCollapsed = commands.isSearchCollapsed?.(panelId) ?? false
  const [busy, setBusy] = useState(false)
  // Distinct from `busy`, which any action sets: this one says a search is
  // owed an answer, so the list can wait instead of reporting no matches.
  const [searching, setSearching] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setLocalError(null)
    try {
      await action()
    } catch (caught) {
      setLocalError(caught instanceof Error ? caught.message : 'Spotify action failed.')
    } finally {
      setBusy(false)
    }
  }

  const error = localError ?? spotify.error
  const runRef = useRef(run)
  runRef.current = run
  const spotifyRef = useRef(spotify)
  spotifyRef.current = spotify
  const posthogRef = useRef(posthog)
  posthogRef.current = posthog

  // Searching while someone types removes the separate "now search" step that
  // a submit button asks for. The debounce keeps a typed word to one request;
  // the sequence guard inside the search calls drops any reply that a later
  // keystroke has already overtaken.
  const searchRef = useRef<DebouncedFunction<(text: string, type: SpotifySearchType) => void> | null>(null)
  useEffect(() => {
    const search = debounce((text: string, type: SpotifySearchType) => {
      void runRef.current(async () => {
        try {
          if (type === 'tracks') {
            await spotifyRef.current.searchTracks(text)
          } else {
            await spotifyRef.current.searchPlaylists(text)
          }
          // One event for a search, for whichever kind. The words typed are
          // not sent.
          posthogRef.current?.capture('spotify_catalog_searched', {
            search_type: type === 'tracks' ? 'track' : 'playlist',
          })
        } finally {
          setSearching(false)
        }
      })
    }, searchDebounceMs)
    searchRef.current = search
    return () => {
      search.cancel()
      searchRef.current = null
    }
  }, [])

  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed.length < minSearchLength) {
      // Clearing the box clears the results with it, rather than leaving the
      // answer to a question that is no longer on screen.
      searchRef.current?.cancel()
      setSearching(false)
      spotifyRef.current.clearSearchResults()
      return
    }
    setSearching(true)
    searchRef.current?.(trimmed, searchType)
  }, [query, searchType])

  // The suggestions this page session offers. Chosen once, in a module that
  // holds the choice, so that a rerender, a resize, a change of board or
  // tldraw redrawing the canvas all leave the same six cards in place.
  const [suggestions, setSuggestions] = useState<CuratedSpotifyPlaylist[]>(getSessionSuggestions)
  const [suggestionSummaries, setSuggestionSummaries] = useState<SpotifyPlaylistSummary[]>([])

  useEffect(() => {
    if (suggestions.length === 0) {
      setSuggestionSummaries([])
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const found = await fetchCuratedPlaylists(suggestions.map((entry) => entry.id))
        if (!cancelled) setSuggestionSummaries(found)
      } catch {
        // Discovery being unavailable costs the suggestions and nothing else,
        // and says nothing about it: the panel simply has none to offer. The
        // search field stays where it was.
        if (!cancelled) setSuggestionSummaries([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [suggestions])

  // Kept in the curated order rather than the order Spotify answered in, and
  // skipping any id Spotify would not describe — a playlist that has been
  // deleted or made private costs a card, not the whole row of them.
  const suggestionCards = useMemo(() => {
    const bySpotifyId = new Map(suggestionSummaries.map((summary) => [summary.id, summary]))
    return suggestions
      .map((entry) => bySpotifyId.get(entry.id) ?? fallbackSuggestion(entry))
      .filter((summary): summary is SpotifyPlaylistSummary => summary !== null)
  }, [suggestions, suggestionSummaries])

  // What Spotify's own player could not load (blocked, offline). Kept as
  // the music it failed on, so choosing other music tries again by itself:
  // a failure once, such as a moment offline, must not keep the player away
  // for the rest of the visit.
  const [failedEntity, setFailedEntity] = useState<string | null>(null)
  // Spotify's player can send the visitor to Spotify's site to log in, and
  // this page is told nothing about it: the click happens inside Spotify's
  // iframe. What it can see is the visitor using the player, this tab being
  // left, and the tab coming back with nothing playing. That is when it
  // welcomes them back, and rebuilds the player so a login made meanwhile has
  // a chance to count. The next press of play then shows whether it did.
  const [returnCheck, setReturnCheck] = useState<ReturnCheck | null>(null)
  // Whole songs heard in this visit: the visitor is logged in to Spotify, and
  // the panel stops offering the login.
  const [wholeSongs, setWholeSongs] = useState(() => visitPlayback.wholeSongs)
  const sectionRef = useRef<HTMLElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  // Per panel rather than in this copy of it: a hidden panel's player plays
  // on, and the copy drawn when it is shown again must ask for the same one.
  const [embedGeneration, setEmbedGeneration] = usePanelSessionState(panelId, 'embed-generation', 0)
  // What to expect from Spotify's player, said in a card the first time this
  // visit that someone chooses music, unless they asked not to see it. The
  // footer reopens it.
  const [noticeOpen, setNoticeOpen] = useState(false)
  const usedEmbedRef = useRef(false)
  // The music Spotify's player had when it was used, so coming back from
  // Spotify's page acts only on that music, not on music chosen since.
  const usedEntityRef = useRef<string | null>(null)
  const leftAfterUsingEmbedRef = useRef(false)
  const embedPlayingRef = useRef(false)

  // The music saved in the board is part of the board, and is shown to
  // whoever opens it: someone who imports or is sent a board has chosen its
  // music along with it, and an empty panel reads as music lost.
  const shownPlaylist = panelPlaylist
  const panelTrack = panel?.config.track ?? null
  const shownSong = spotify.selectedTrack ?? panelTrack
  // What Spotify's player is given: the song if the board keeps one, else the
  // playlist. Both are public Spotify URIs.
  const embedEntity = shownSong?.uri ?? shownPlaylist.uri ?? null
  const embedFailed = failedEntity !== null && failedEntity === embedEntity

  // A different board has a different saved playlist, and nothing chosen in
  // the last one carries over to it.
  //
  // Only a change counts: React's development mode runs every effect twice when
  // a component mounts, so it remembers which board it last saw and does
  // nothing when the board is the same.
  const lastBoardIdRef = useRef(boards.activeBoard?.id)
  useEffect(() => {
    if (lastBoardIdRef.current === boards.activeBoard?.id) return
    lastBoardIdRef.current = boards.activeBoard?.id
    // "Welcome back" is about the music of the board it was said in.
    setReturnCheck(null)
    usedEmbedRef.current = false
    usedEntityRef.current = null
    leftAfterUsingEmbedRef.current = false
  }, [boards.activeBoard?.id])

  // The use of the player belongs to the music it had. Music changed since
  // (even changed back to the same music, which is a new choice) means a
  // later return is not about that use.
  useEffect(() => {
    if (usedEntityRef.current === null || usedEntityRef.current === embedEntity) return
    usedEntityRef.current = null
    usedEmbedRef.current = false
    leftAfterUsingEmbedRef.current = false
  }, [embedEntity])

  // Leaving the tab after using Spotify's player, then coming back to it.
  // Coming back to music that is still playing says nothing and touches
  // nothing: the visitor only looked at another tab, and rebuilding the player
  // would cut the music off.
  useEffect(() => {
    function handleVisibility() {
      if (document.visibilityState === 'hidden') {
        if (usedEmbedRef.current) leftAfterUsingEmbedRef.current = true
        return
      }
      if (!leftAfterUsingEmbedRef.current) return
      leftAfterUsingEmbedRef.current = false
      if (embedPlayingRef.current) return
      usedEmbedRef.current = false
      const usedEntity = usedEntityRef.current
      usedEntityRef.current = null
      setReturnCheck('waiting')
      // The results put away, so what to do next is the first thing seen,
      // beside the player it is about, rather than squeezed under a list.
      // A return of its own (D4): an undo step when it changes anything, and
      // only for the music that was in the player when it was used.
      const latest = latestRef.current
      // Not for a panel whose size is part of a composition (Policy B):
      // playing music is not a reason to reshape what someone arranged.
      if (latest.canCollapse && !latest.collapsed && !latest.isProtected() && usedEntity !== null && usedEntity === latest.embedEntity) latest.hideSearch?.(panelId)
      setEmbedGeneration((generation) => generation + 1)
      posthogRef.current?.capture('spotify_embed_returned')
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  // Spotify's login page, in a new tab so the board stays open behind it.
  // When the panel already has a player, leaving through this link counts as
  // using it: coming back then rebuilds the player, so the login can count,
  // and says what to do next.
  function leaveToLogIn() {
    if (embedEntity) {
      usedEmbedRef.current = true
      usedEntityRef.current = embedEntity
    }
    posthogRef.current?.capture('spotify_login_link_opened')
  }

  const results = searchType === 'tracks' ? spotify.tracks : spotify.playlists
  const searchState: MusicSearchState = query.trim().length < minSearchLength
    ? 'waiting'
    : searching
      ? 'searching'
      : results.length === 0
        ? 'no-matches'
        : 'results'

  // What the panel shows -- what fills the middle, which one part names the
  // music, the one line about what to do next -- is decided in one place,
  // from these inputs, and only drawn here. See musicPanelView.ts.
  const view = musicPanelView({
    focusView,
    momentView,
    searchCollapsed,
    searchState,
    suggestionCount: suggestionCards.length,
    heldTrack: spotify.selectedTrack,
    boardTrack: panelTrack,
    boardPlaylist: panelPlaylist,
    embedFailed,
    returnCheck,
    wholeSongs,
  })
  const searchHidden = !view.showSearch
  const chosen = view.chosen

  // The height that fits what is left once the search is put away (or in
  // focus view): the way back to the search, and Spotify's player in its
  // frame. Measured from the panel as drawn, since the player's height
  // follows the canvas zoom. Only measures: the commands that use it
  // (App.tsx) decide whether and how the panel is resized. Undefined when
  // the panel is not drawn as `expect` says, or there is nothing to fit.
  function measureFitHeight(expect: FitExpectation, current: number): number | undefined {
    const section = sectionRef.current
    const body = bodyRef.current
    if (!section || !body || momentView || commands.isPanelFullScreen(panelId)) return undefined
    if (expect === 'focus' && !section.classList.contains('is-focus-view')) return undefined
    if (expect === 'search-hidden' && !section.classList.contains('is-search-hidden')) return undefined
    // Focus view with nothing to play has no player to fit the panel to.
    if (focusView && (body.querySelector<HTMLElement>('.spotify-player-block')?.offsetHeight ?? 0) === 0) return undefined
    // One pass: the height that would fit, from the panel drawn at `height`.
    const fitFrom = (height: number): number | undefined => {
      const bodyStyle = getComputedStyle(body)
      let needed = Number.parseFloat(bodyStyle.paddingTop) + Number.parseFloat(bodyStyle.paddingBottom)
      for (const child of body.children) {
        const element = child as HTMLElement
        const style = getComputedStyle(element)
        if (style.position === 'absolute' || style.display === 'none') continue
        // The player's block is centred with automatic margins, which read
        // back as all the free room; the gap above it is Find music's own.
        const margins = element.classList.contains('spotify-player-block')
          ? 0
          : Number.parseFloat(style.marginTop) + Number.parseFloat(style.marginBottom)
        needed += element.offsetHeight + margins
      }
      // Negative when the player has grown past the panel: it then grows too.
      const surplus = body.clientHeight - needed
      if (section.offsetHeight <= 0) return undefined
      if (Math.abs(surplus) <= 1) return height
      // The panel is measured in its own pixels and sized in the canvas's;
      // the ratio between the two carries the one into the other.
      return Math.round(height - (surplus * height) / section.offsetHeight)
    }
    // The player's frame stretches with the panel, so a height measured at
    // the panel's old size is a few pixels off once the panel has it. The
    // panel's frame is laid out at each candidate in turn -- the element's own
    // style only, never the board -- until the answer stops changing, then
    // given back its size. What is returned is the height that fits as
    // settled, not a first guess a later measurement would correct; four
    // passes bound the work, and an answer that has not settled by then is
    // no answer (undefined), never the last guess.
    const frame = section.closest<HTMLElement>('.canvas-panel-shell')
    let height = fitFrom(current)
    if (!frame || height === undefined) return height
    const ownHeight = frame.style.height
    let settled = false
    try {
      for (let pass = 0; pass < 4; pass += 1) {
        frame.style.height = `${height}px`
        const next = fitFrom(height)
        if (next === undefined) return undefined
        if (Math.abs(next - height) <= 1) { settled = true; break }
        height = next
      }
    } finally {
      frame.style.height = ownHeight
    }
    return settled ? height : undefined
  }
  const measureFitHeightRef = useRef(measureFitHeight)
  measureFitHeightRef.current = measureFitHeight

  // The canvas copy offers its measurement to the commands; an Editor window
  // has no registerFitMeasurer, so it never resizes the canvas shape.
  const { registerFitMeasurer, reportPanelFit } = commands
  useEffect(() => registerFitMeasurer?.(panelId, (expect, current) => measureFitHeightRef.current(expect, current)), [registerFitMeasurer, panelId])

  // What every hide, show and return reads at the moment it happens.
  const latestRef = useRef({ canCollapse: false, collapsed: false, embedEntity: null as string | null, hideSearch: commands.hideSearch, isProtected: () => false as boolean })

  // Spotify's player keeps its size on screen, so zooming the board changes
  // its height in the panel's own pixels. While the panel is fitted to the
  // player (focus view, or the search put away), what it needs is reported
  // as the player changes size, and App keeps a fitted panel fitted -- but
  // not one resized by hand. Outside the undo history (category C).
  useEffect(() => {
    const block = bodyRef.current?.querySelector<HTMLElement>('.spotify-player-block')
    if (!searchHidden || momentView || !block || !reportPanelFit) return
    const expect: FitExpectation = focusView ? 'focus' : 'search-hidden'
    const report = () => {
      const section = sectionRef.current
      if (!section) return
      const height = section.offsetHeight
      if (height <= 0) return
      reportPanelFit(panelId, (current) => measureFitHeightRef.current(expect, current))
    }
    let lastHeight = block.offsetHeight
    report()
    const observer = new ResizeObserver(() => {
      if (block.offsetHeight === lastHeight) return
      lastHeight = block.offsetHeight
      report()
    })
    observer.observe(block)
    return () => observer.disconnect()
  }, [searchHidden, focusView, momentView, reportPanelFit, panelId])

  function hideSearch() {
    commands.hideSearch?.(panelId)
  }

  // The list is given whatever height the column has left over, which lands
  // mid-row as often as not and leaves a sliced playlist along the bottom
  // edge. Row height is fluid — the artwork and padding both scale with the
  // panel — so the whole number of rows that fits can only be measured, not
  // written down. Round the list down to that many. The suggestions are laid
  // out separately and deliberately stay outside this: they are a grid of
  // whole cards that is either there or not.
  const listRef = useRef<HTMLDivElement | null>(null)
  // Fewer than two whole rows of results fit beside the player: while the
  // visitor searches, the results then cover the player instead (below).
  // Worked out as if the player were in its place either way, so covering it
  // does not change the answer.
  const [roomShort, setRoomShort] = useState(false)
  // List while choosing, player after: while the visitor searches, the
  // results get the room and the player is compact; once something is
  // chosen, the player gets the room back -- its full-size layout is the one
  // that keeps the play button when the panel is narrow.
  const [choosing, setChoosing] = useState(false)
  // Results over the player: where the panel is too short for the player and
  // a useful list together, the results cover the player while the visitor
  // searches, and uncover it when something is chosen or they leave the
  // search. Covered, not hidden or moved: Spotify's player stays exactly as
  // it is underneath, so what it is playing carries on.
  const resultsOverPlayer = choosing && roomShort && view.middle === 'results' && !!view.embed && !view.embed.hidden && !focusView
  useEffect(() => {
    // The list sits in a frame, and the frame in the panel's column. The
    // frame takes the list's height, so the room is measured in the column.
    const list = listRef.current
    const column = list?.parentElement?.parentElement
    if (!list || !column) return

    function snapToWholeRows() {
      const list = listRef.current
      const frame = list?.parentElement
      const column = frame?.parentElement
      if (!list || !frame || !column) return
      const row = list.querySelector<HTMLElement>('.playlist-option')
      if (!row) {
        list.style.minHeight = ''
        list.style.maxHeight = ''
        return
      }
      // offsetHeight throughout, never getBoundingClientRect: a panel is drawn
      // inside tldraw's canvas, which scales it with a CSS transform. A rect
      // comes back in screen pixels and clientHeight in the panel's own, so
      // mixing them measures the list in one unit and the room for it in
      // another — true at zoom 1, and wrong by the zoom factor everywhere
      // else. Full screen is where the two are furthest apart.
      const listStyle = getComputedStyle(list)
      const gap = Number.parseFloat(listStyle.rowGap) || 0
      const pitch = row.offsetHeight + gap
      if (pitch <= 0) return
      // The room the column has for the list, worked out from everything that
      // is not the list. Deriving it from the list's own height instead would
      // feed each rounding back into the next one, and the list would creep
      // shorter on every pass.
      const columnStyle = getComputedStyle(column)
      const frameStyle = getComputedStyle(frame)
      let available = column.clientHeight
        - Number.parseFloat(columnStyle.paddingTop)
        - Number.parseFloat(columnStyle.paddingBottom)
        - Number.parseFloat(listStyle.marginTop)
        - Number.parseFloat(listStyle.marginBottom)
        // The frame's own edges: its margins, padding and border.
        - Number.parseFloat(frameStyle.marginTop)
        - Number.parseFloat(frameStyle.marginBottom)
        - Number.parseFloat(frameStyle.paddingTop)
        - Number.parseFloat(frameStyle.paddingBottom)
        - Number.parseFloat(frameStyle.borderTopWidth)
        - Number.parseFloat(frameStyle.borderBottomWidth)
      // A part lifted out of the column (the player, while the results
      // cover it) takes no room from the list.
      let lifted = 0
      for (const sibling of column.children) {
        if (sibling === frame) continue
        const siblingStyle = getComputedStyle(sibling)
        const space = (sibling as HTMLElement).offsetHeight
          + Number.parseFloat(siblingStyle.marginTop)
          + Number.parseFloat(siblingStyle.marginBottom)
        if (siblingStyle.position === 'absolute') lifted += space
        else available -= space
      }
      setRoomShort(available - lifted < (2 * pitch) - gap)
      // Not even one row fits. Asking for one anyway would push the playback
      // controls out of the bottom of a column that does not scroll, and the
      // controls matter more than a whole row does.
      if (available < pitch - gap) {
        // 0, not "": clearing it hands the height back to the stylesheet's
        // floor, which is the very thing squeezing the controls out here.
        list.style.minHeight = '0px'
        list.style.maxHeight = `${Math.max(0, available)}px`
        return
      }
      const whole = Math.max(1, Math.floor((available + gap) / pitch))
      const height = (whole * pitch) - gap
      // Both ends, because the stylesheet's floor is a round pixel count and
      // would put a sliced row back at the bottom of a short panel.
      list.style.minHeight = `${height}px`
      list.style.maxHeight = `${height}px`
      // Rounding down leaves up to a row over. The frame fits the rows, so
      // that room falls below the player's frame, at the foot of the panel:
      // inside the frame it read as a box too tall for what it held, and
      // between the frames as a gap that changed size.
    }

    snapToWholeRows()
    const observer = new ResizeObserver(snapToWholeRows)
    observer.observe(column)
    observer.observe(list)
    // Everything else in the column takes room from the list, and changes
    // size on its own: Spotify's player settles on its height only once it
    // has loaded, and again when the canvas zoom changes. Without this the
    // list kept the room it had before, and a whole row's worth sat empty.
    for (const sibling of column.children) {
      if (sibling !== list.parentElement) observer.observe(sibling)
    }
    return () => observer.disconnect()
  // resultsOverPlayer: lifting the player out of the column changes no size
  // the observer sees, so the list is fitted again when it changes.
  }, [searchHidden, searchType, results.length, view.middle, view.nextStep, resultsOverPlayer])

  const searchInputRef = useRef<HTMLInputElement | null>(null)

  // The × in the field: what was typed, and the results with it. The music
  // stays.
  function clearTyping() {
    setQuery('')
    setLocalError(null)
    setReturnCheck(null)
    searchInputRef.current?.focus()
  }

  // Back to how a new panel starts: nothing typed, nothing found, no music.
  // Undo in the top bar brings the music back, as for any other change to
  // the board.
  function resetPanel() {
    setQuery('')
    setLocalError(null)
    searchRef.current?.cancel()
    spotify.clearSearchResults()
    // With no music the search shows; a collapsed search ends in the same
    // undo step as the music going (App.tsx clearMusic).
    if (commands.clearMusic) {
      commands.clearMusic(panelId)
      spotify.removeMusic(panelId, { stateOnly: true })
    } else spotify.removeMusic(panelId)
    setReturnCheck(null)
  }

  // Going back to the search is moving on: the note about coming back from
  // Spotify goes, rather than squeezing in again between the results and
  // the player.
  function showSearchAgain() {
    setReturnCheck(null)
    // The height the panel had before the search was put away, so the
    // results have their room again. Never shorter than it is now: a panel
    // made taller meanwhile keeps what it was given (App.tsx showSearch).
    commands.showSearch?.(panelId)
  }

  // Spotify gives a visitor who is not logged in a 30-second preview, and
  // says so only through the length it reports once play is pressed. A
  // little over 30 seconds leaves room for rounding; a real song that short
  // is rare, and would only bring the login link back.
  function notePlayedLength(milliseconds: number) {
    const whole = milliseconds > previewLengthLimitMs
    visitPlayback.wholeSongs = whole
    setWholeSongs(whole)
    setReturnCheck((current) => (current === null ? null : whole ? 'whole' : 'previews'))
    if (whole) posthogRef.current?.capture('spotify_whole_song_played')
  }

  // A new board starts this panel short. Using it makes room: the first
  // letters typed (below, in the field's change handler) and music chosen
  // (in the choice's own write, panelStore.ts) both grow it. Never because a
  // panel in use happens to be short -- undoing the growth must stick.
  latestRef.current = { canCollapse: view.canPutSearchAway && !focusView && !momentView, collapsed: searchCollapsed, embedEntity, hideSearch: commands.hideSearch, isProtected: () => commands.isCompositionProtected?.(panelId) ?? false }

  // A protected composition keeps its size (Policy B), so the player has to
  // fit the panel rather than the panel the player: the room the panel's
  // body has for the player's strip, in the panel's own pixels -- the strip's
  // height now plus whatever room is left over, which is the same whichever
  // way the strip is drawn. Measured only while the panel is protected.
  const compositionProtected = commands.isCompositionProtected?.(panelId) ?? false
  const [stripBudget, setStripBudget] = useState<number | undefined>(undefined)
  const [stripWidth, setStripWidth] = useState(0)
  const linkRoomRef = useRef(0)
  // Where the room is short, the login link goes to the footer so the
  // full-size player (the one that keeps its play button) fits: the strip says.
  const [linkToFooter, setLinkToFooter] = useState(false)
  const loginMoved = linkToFooter && compositionProtected && stripBudget !== undefined && view.login === 'body' && !!view.embed && !view.embed.hidden
  // Leaving the search ends choosing: Escape in the field, or a press
  // anywhere but the field and the results. Pressing a result is the choice
  // itself, handled where it is made.
  useEffect(() => {
    if (!choosing) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (target?.closest?.('.spotify-search-row, .spotify-results-frame')) return
      setChoosing(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [choosing])
  useEffect(() => {
    const body = bodyRef.current
    if (!compositionProtected || !body || typeof ResizeObserver === 'undefined') { setStripBudget(undefined); return }
    const measure = () => {
      // Results with no room for one whole row are folded away rather than
      // left as an empty bar. Hidden, not removed, so the room is unchanged.
      const frame = body.querySelector<HTMLElement>('.spotify-results-frame')
      const list = frame?.querySelector<HTMLElement>('.playlist-list')
      const row = list?.firstElementChild as HTMLElement | null | undefined
      if (frame && list) frame.classList.toggle('is-folded', list.clientHeight < (row?.offsetHeight || 1))
      const strip = body.querySelector<HTMLElement>('.spotify-embed-strip')
      if (!strip || body.clientHeight <= 0) return
      const bodyStyle = getComputedStyle(body)
      let needed = Number.parseFloat(bodyStyle.paddingTop) + Number.parseFloat(bodyStyle.paddingBottom)
      for (const child of body.children) {
        const element = child as HTMLElement
        const style = getComputedStyle(element)
        if (style.position === 'absolute' || style.display === 'none') continue
        const margins = element.classList.contains('spotify-player-block') ? 0 : Number.parseFloat(style.marginTop) + Number.parseFloat(style.marginBottom)
        // A part that gives way (the results' frame) counts at the least it
        // can shrink to, not the room it has taken: it grows into whatever the
        // compact player leaves, and counting that would keep the compact
        // player for good -- without its play button when it is narrow.
        const givesWay = Number.parseFloat(style.flexShrink) > 0 && style.minHeight !== 'auto'
        needed += (givesWay ? Number.parseFloat(style.minHeight) || 0 : element.offsetHeight) + margins
      }
      // The room is measured without the login link under the player, which
      // can give its place up to the footer; what it takes is kept from when
      // it was last there, as it is not measurable from the footer.
      const link = body.querySelector<HTMLElement>('.spotify-player-block > .spotify-login-link')
      if (link) {
        const linkStyle = getComputedStyle(link)
        const blockGap = Number.parseFloat(getComputedStyle(link.parentElement!).rowGap) || 0
        linkRoomRef.current = Math.ceil(link.offsetHeight + Number.parseFloat(linkStyle.marginTop) + Number.parseFloat(linkStyle.marginBottom) + blockGap)
      }
      const budget = Math.floor(strip.offsetHeight + body.clientHeight - needed + (link ? linkRoomRef.current : 0))
      // Covered by the results, the player keeps the size it had: with it
      // lifted out of the column the room looks larger than it is, and a
      // player that changed size under the cover would change back on a choice.
      if (!resultsOverPlayer) setStripBudget((previous) => (previous !== undefined && Math.abs(previous - budget) <= 1 ? previous : budget))
      setStripWidth(strip.offsetWidth)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    for (const child of body.children) observer.observe(child)
    return () => observer.disconnect()
  }, [compositionProtected, focusView, searchHidden, embedEntity, view.middle, resultsOverPlayer])

  function explainPreviewsOnce() {
    setReturnCheck(null)
    // Whole songs already playing: there are no previews to explain.
    if (visitPlayback.wholeSongs) return
    if (previewNoticeVisit.shown || isPreviewNoticeHidden()) return
    previewNoticeVisit.shown = true
    setNoticeOpen(true)
  }

  /**
   * A click on a playlist, wherever it is offered. It is chosen, and Spotify's
   * own player below loads it, waiting for the visitor to press play.
   */
  function choosePlaylist(playlist: SpotifyPlaylistSummary, source: 'search' | 'curated') {
    setChoosing(false)
    if (source === 'curated') posthog.capture('spotify_curated_playlist_selected')
    spotify.selectPlaylist(playlist, panelId)
    explainPreviewsOnce()
  }

  function chooseTrack(track: SpotifyTrackSummary) {
    setChoosing(false)
    spotify.selectTrack(track, panelId)
    explainPreviewsOnce()
  }

  // The way to whole songs. In the body it always sits in one place, right
  // under Spotify's player, so it is found where it was last seen; the
  // footer's small print is only for where the body has no room. Gone once
  // whole songs play: the visitor is logged in.
  const loginLink = (
    <a className="spotify-login-link" href={SPOTIFY_LOGIN_URL} target="_blank" rel="noopener noreferrer" onClick={leaveToLogIn}>
      Log in to Spotify to hear whole songs
    </a>
  )
  // The line about Spotify's player goes with the player, above it. Only the
  // panel's own cover, shown when the player could not load, keeps it under
  // itself; the focus view keeps it in the footer.
  // One line in the footer, cut with "…" when it is long; the whole text is
  // the tooltip, so nothing is lost when it is cut.
  const footerMeta = focusView
    ? view.nextStep ?? loadedMusicLabel(shownSong, shownPlaylist.name)
    : shownSong?.name ?? shownPlaylist.name ?? 'No playlist loaded'
  const noteWithPlayer = view.nextStep !== null && !focusView && view.middle !== 'cover'

  // The one action that goes with the line about Spotify's player, when there
  // is one: reload after a login elsewhere, or listen on Spotify itself when
  // its player cannot load here. Never in a moment: it is a picture of the
  // board, where nothing can be pressed.
  const embedHelp = momentView ? null : view.offerReload ? (
    <button className="card-icon-button is-wide spotify-embed-action" type="button" onClick={() => window.location.reload()}>
      <RotateCcw size={16} aria-hidden="true" />
      Reload page
    </button>
  ) : embedFailed ? (
    <div className="spotify-embed-actions">
      {/* A new player, which loads Spotify's player afresh. */}
      <button
        className="card-icon-button is-wide spotify-embed-action"
        type="button"
        onClick={() => {
          setFailedEntity(null)
          setEmbedGeneration((generation) => generation + 1)
        }}
      >
        <RotateCcw size={16} aria-hidden="true" />
        Try again
      </button>
      {chosen?.url ? (
        <a className="card-icon-button is-wide spotify-embed-action" href={chosen.url} target="_blank" rel="noreferrer">
          <ExternalLink size={16} aria-hidden="true" />
          Open in Spotify
        </a>
      ) : null}
    </div>
  ) : null

  return (
    <section ref={sectionRef} className={`panel panel-spotify-surface${focusView && !momentView ? ' is-focus-view' : ''}${searchHidden ? ' is-search-hidden' : ''}${momentView && !view.chosen ? ' is-moment-empty' : ''}${view.middle === 'player' ? ' is-player-middle' : ''}${resultsOverPlayer ? ' is-results-over-player' : ''}`}>
      <PanelHeader
        panelId={panelId}
        panelType="spotify"
        title="Music"
        // SPIKE: grouped like the Writing menu -- finding music, how the panel
        // looks, then the panel itself (focus view joins it, beside the other
        // sizes).
        menuSections={[{ heading: 'Find music', items: [
          // What the search looks for is a setting, not something to decide on
          // every visit, so it lives here and the field gets the whole row. The
          // field's own placeholder says which is on.
          ...(!searchHidden ? [{
            id: 'search-type',
            kind: 'choices' as const,
            label: 'Search for',
            icon: <Search size={17} aria-hidden="true" />,
            // The field below says what it now searches, so there is nothing
            // to compare with the menu open.
            closeOnSelect: true,
            options: [
              { id: 'playlists', label: 'Search for playlists', content: 'Playlists', checked: searchType === 'playlists', onSelect: () => setSearchType('playlists') },
              { id: 'songs', label: 'Search for songs', content: 'Songs', checked: searchType === 'tracks', onSelect: () => setSearchType('tracks') },
            ],
          }] : []),
        ] }, { heading: 'View', items: [
          // One name whether on or off, with a tick for on, so it is in the
          // same place under the same words every time it is looked for.
          ...(view.canPutSearchAway && !focusView ? [{
            id: 'search-visibility',
            label: 'Show the search',
            icon: <Disc3 size={17} aria-hidden="true" />,
            checked: !searchCollapsed,
            onSelect: () => (searchCollapsed ? showSearchAgain() : hideSearch()),
          }] : []),
          {
            id: 'focus-view',
            label: 'Focus view',
            icon: <ChevronsDownUp size={17} aria-hidden="true" />,
            checked: focusView,
            onSelect: () => commands.togglePanelFocusView(panelId),
          },
        ] }]}
      />

      <div ref={bodyRef} className="panel-body" {...panelContentProps}>
        {view.showSearch ? (
          /* Results follow the typing, so the only thing left for Enter to
             do is skip the wait -- there is no button to press. */
          <form
            className="input-row spotify-search-row"
            role="search"
            onSubmit={(event) => {
              event.preventDefault()
              searchRef.current?.flush()
            }}
          >
            <input
              ref={searchInputRef}
              aria-label={searchType === 'tracks' ? 'Search songs' : 'Search playlists'}
              value={query}
              onChange={(event) => {
                const next = event.target.value
                if (query.trim() === '' && next.trim() !== '') commands.expandPanelFromStartingHeight(panelId)
                setQuery(next)
                setChoosing(true)
                setReturnCheck(null)
              }}
              onFocus={() => setChoosing(true)}
              onPointerDown={() => setChoosing(true)}
              onKeyDown={(event) => { if (event.key === 'Escape') setChoosing(false) }}
              placeholder={searchType === 'tracks' ? 'Search songs' : 'Search playlists'}
            />
            {/* Clears what was typed and nothing else, inside the field it
                belongs to. Reset panel, below, is the bigger step. */}
            {query !== '' ? (
              <button className="spotify-search-clear" type="button" onClick={clearTyping} aria-label="Clear what you typed" title="Clear what you typed">
                <X size={16} aria-hidden="true" />
              </button>
            ) : null}
          </form>
        ) : null}

        {view.showSearchActions ? (
          /* Once there is music: start over, or put the search away and
             leave Spotify's player. Two halves, so neither looks like the
             more important one. */
          <div className="spotify-search-actions">
            <button className="card-icon-button is-wide spotify-reset-button" type="button" onClick={resetPanel} title="Clears the search and takes the music off the board. Undo brings it back.">
              <RotateCcw size={18} />
              Reset panel
            </button>
            <button className="card-icon-button is-wide" type="button" onClick={hideSearch}>
              <ChevronsDownUp size={18} />
              Hide search
            </button>
          </div>
        ) : null}

        {searchCollapsed && view.canPutSearchAway && !focusView && !momentView ? (
          /* Quiet on purpose: with the search put away the music leads, and
             this is only the way back to choosing something else. It says
             music, not playlist, because a song may be what is loaded. */
          <button className="spotify-show-search" type="button" onClick={showSearchAgain}>
            <Search size={16} aria-hidden="true" />
            Find music
          </button>
        ) : null}

        {/* Each of these has a key because they share one spot in the panel,
            and most are a plain div. Without keys React would reuse one
            element for all of them, and the height snapToWholeRows writes
            on the list would stay behind on whatever replaced it. The two
            lists share a key: that effect runs again when they swap. */}
        {view.middle === 'cover' ? (
          /* The music shown the way an album is, where Spotify's player is
             not there to show it: in a moment, or when the player could not
             load. */
          <div key="cover" className="spotify-chosen is-featured" role={view.nextStep ? 'status' : undefined}>
            <div className="spotify-featured-cover">
              {view.chosen?.image ? <img src={view.chosen.image} alt="" /> : <div className="album-frame-empty" />}
            </div>
            {view.namer === 'cover' && view.chosen ? (
              <div className="track-copy">
                <p className="track-title">{view.chosen.title}</p>
                <p className="track-meta">{view.chosen.meta}</p>
                {/* No link back here: this cover stands in for Spotify's player
                    only in a moment (a screenshot, where nothing can be
                    clicked) and when the player failed to load, where Open in
                    Spotify below already is the link. */}
              </div>
            ) : null}
            {view.nextStep ? <p className="spotify-chosen-note">{view.nextStep}</p> : null}
            {embedHelp}
          </div>
        ) : view.middle === 'suggestions' ? (
          <section className="spotify-suggestions" aria-label="Suggested playlists">
            <h3 className="spotify-suggestions-heading">Suggested for this session</h3>
            <div className="spotify-suggestion-grid">
              {suggestionCards.map((suggestion) => {
                const isChosen = suggestion.id === shownPlaylist.id
                return (
                  <div className="spotify-choice is-card" key={suggestion.id}>
                    <button
                      className={isChosen ? 'suggestion-card is-current' : 'suggestion-card'}
                      type="button"
                      aria-pressed={isChosen}
                      disabled={busy}
                      onClick={() => choosePlaylist(suggestion, 'curated')}
                    >
                      {suggestion.image ? <img src={suggestion.image} alt="" /> : <div className="suggestion-card-art" />}
                      <strong>{suggestion.name}</strong>
                    </button>
                    <SpotifyLinkBack url={suggestion.url} name={suggestion.name} />
                  </div>
                )
              })}
            </div>
            {/* Secondary on purpose: searching is what this panel is for,
                and this only redeals the cards. */}
            <button
              className="spotify-suggestions-shuffle"
              type="button"
              onClick={() => {
                setSuggestions(shuffleSessionSuggestions())
                posthog.capture('spotify_suggestions_shuffled')
              }}
            >
              <Shuffle size={15} aria-hidden="true" />
              Shuffle suggestions
            </button>
          </section>
        ) : view.middle === 'results' && searchType === 'tracks' ? (
          <div key="results" className="spotify-frame spotify-results-frame">
          <div ref={listRef} className="playlist-list" aria-label="Track search results">
            {spotify.tracks.map((track) => {
              const isChosen = spotify.selectedTrack?.id === track.id
              return (
                <div className="spotify-choice is-row" key={track.id}>
                  <button
                    className={isChosen ? 'playlist-option is-current' : 'playlist-option'}
                    type="button"
                    aria-pressed={isChosen}
                    disabled={busy}
                    onClick={() => chooseTrack(track)}
                  >
                    {track.image ? <img src={track.image} alt="" /> : <div />}
                    <span>
                      <strong>{track.name}</strong>
                      <small>{track.artists} - {track.album}</small>
                    </span>
                  </button>
                  <SpotifyLinkBack url={track.url} name={track.name} />
                </div>
              )
            })}
            {searchState === 'searching' ? <p className="playlist-list-note">Looking for songs…</p> : null}
            {searchState === 'no-matches' ? <p className="playlist-list-note">No songs match that search.</p> : null}
          </div>
          </div>
        ) : view.middle === 'results' ? (
          <div key="results" className="spotify-frame spotify-results-frame">
          <div ref={listRef} className="playlist-list" aria-label="Playlist search results">
            {spotify.playlists.map((playlist) => {
              const isChosen = playlist.id === shownPlaylist.id
              return (
                <div className="spotify-choice is-row" key={playlist.id}>
                  <button
                    className={isChosen ? 'playlist-option is-current' : 'playlist-option'}
                    type="button"
                    aria-pressed={isChosen}
                    disabled={busy}
                    // Chooses the playlist; Spotify's player loads it.
                    onClick={() => choosePlaylist(playlist, 'search')}
                  >
                    {playlist.image ? <img src={playlist.image} alt="" /> : <div />}
                    <span>
                      <strong>{playlist.name}</strong>
                      <small>
                        {playlist.owner} - {playlist.trackCount} tracks
                      </small>
                    </span>
                  </button>
                  <SpotifyLinkBack url={playlist.url} name={playlist.name} />
                </div>
              )
            })}
            {searchState === 'results' && spotify.playlistsHaveMore ? (
              <button className="card-icon-button is-wide playlist-list-more" type="button" disabled={busy} onClick={() => { setChoosing(true); void run(spotify.loadMorePlaylists) }}>
                Show more playlists
              </button>
            ) : null}
            {searchState === 'searching' ? <p className="playlist-list-note">Looking for playlists…</p> : null}
            {searchState === 'no-matches' ? <p className="playlist-list-note">No playlists match that search.</p> : null}
          </div>
          </div>
        ) : view.middle === 'empty' ? (
          /* Nothing chosen and nothing to suggest: one line on how to
             start, rather than a blank panel that reads as broken. */
          <div key="empty" className="spotify-empty">
            <p className="muted">{`Search for a ${searchType === 'tracks' ? 'song' : 'playlist'} to play with this board.`}</p>
            {view.login === 'body' ? loginLink : null}
          </div>
        ) : null}

        {focusView && !momentView && !chosen ? (
          /* The focus view has no search, so with nothing chosen it would be
             an empty box. Say so, and offer the way back to the search. */
          <div key="focus-empty" className="spotify-empty spotify-focus-empty">
            <p className="muted">No music chosen yet.</p>
            <button className="card-icon-button is-wide" type="button" onClick={() => commands.togglePanelFocusView(panelId)}>
              <Search size={16} aria-hidden="true" />
              Find music
            </button>
          </div>
        ) : null}

        {/* Spotify's player with what goes with it: the line about it above,
            the way to log in under it. One block in one place in every view,
            so the player never jumps and the login is always found under it.
            It is always drawn, even empty, so that a change of view never
            moves the player in the page, which would restart it. */}
        {/* Framed like the results above it, so the panel reads as two
            stacked boxes -- what you can choose, and what is playing --
            rather than parts scattered down the column. Not in the focus
            view, where the player is the whole body, nor when it is hidden. */}
        <div className={`spotify-player-block${view.embed && !view.embed.hidden && !focusView ? ' spotify-frame is-framed' : ''}`} role={noteWithPlayer ? 'status' : undefined}>
          {noteWithPlayer ? <p className="spotify-chosen-note">{view.nextStep}</p> : null}
          {noteWithPlayer ? embedHelp : null}
          {view.embed && embedEntity ? (
            <SpotifyEmbedStrip
              // A new key is a new player: how the panel picks up a Spotify
              // login made in another tab while the visitor was away.
              key={embedGeneration}
              keepAs={{ panelId, generation: embedGeneration }}
              entity={embedEntity}
              height={view.embed.height}
              hidden={view.embed.hidden}
              budget={compositionProtected ? stripBudget : undefined}
              linkRoom={view.login === 'body' ? linkRoomRef.current : 0}
              width={stripWidth}
              preferCompact={choosing && view.middle === 'results' && !resultsOverPlayer}
              onLinkPlacement={(inBody) => setLinkToFooter(!inBody)}
              onStatus={(status) => {
                if (status === 'failed') setFailedEntity(embedEntity)
              }}
              onInteract={() => {
                usedEmbedRef.current = true
                usedEntityRef.current = embedEntity
              }}
              onPlayingChange={(playing) => {
                embedPlayingRef.current = playing
              }}
              onPlayedLength={notePlayedLength}
            />
          ) : null}
          {view.login === 'body' && view.embed && !view.embed.hidden && !loginMoved ? loginLink : null}
        </div>

      </div>

      <footer className="card-footer" {...panelContentProps}>
        <span className="card-footer-meta" role={focusView && view.nextStep ? 'status' : undefined} title={footerMeta}>
          {footerMeta}
        </span>
        <div className="card-footer-status">
          {focusView ? embedHelp : null}
          {/* The panel is titled "Music", so the service is credited here
              instead, with Spotify's official full logo, as its Developer
              Policy (II.4.1) and branding guidelines ask: white on a dark
              theme, black on a light one, picked by the stylesheet. */}
          <span className="spotify-attribution">
            <img className="spotify-logo is-for-dark" src="/brand/spotify/Spotify_Full_Logo_RGB_White.png" alt="Spotify" />
            <img className="spotify-logo is-for-light" src="/brand/spotify/Spotify_Full_Logo_RGB_Black.png" alt="Spotify" />
          </span>
          {error ? (
            <span className="error-text">{error}</span>
          ) : (focusView && view.nextStep) || wholeSongs ? null : (
            <>
              {/* Short on screen so the footer stays one line beside Spotify's
                  logo; the full wording is the accessible name and the tooltip,
                  and starts with what is shown. */}
              <button className="spotify-footer-link" type="button" onClick={() => setNoticeOpen(true)} aria-label="Previews without a login" title="Previews without a login: what to expect from Spotify's player">
                Previews
              </button>
              {/* Only where the body has no room for it: the focus view, the
                  suggestions or results before anything is chosen, and a
                  panel a layout sized where the full-size player needs it. */}
              {view.login === 'footer' || loginMoved ? (
                <a className="spotify-footer-link" href={SPOTIFY_LOGIN_URL} target="_blank" rel="noopener noreferrer" onClick={leaveToLogIn} aria-label="Log in to Spotify" title="Log in to Spotify: opens Spotify's login page in a new tab">
                  Log in
                </a>
              ) : null}
            </>
          )}
        </div>
      </footer>
      {noticeOpen ? <SpotifyPreviewNotice onClose={() => setNoticeOpen(false)} loginUrl={SPOTIFY_LOGIN_URL} onLogIn={leaveToLogIn} /> : null}
    </section>
  )
}

/**
 * The way to the music on Spotify itself. Spotify's Developer Policy (II.4.2)
 * asks that its cover art and names always come with a link back to them on
 * Spotify. A sibling of the card's own button, not inside it, since a link
 * cannot sit inside a button; and never on the cover art, which Spotify's
 * branding rules say must not be overlaid.
 */
function SpotifyLinkBack({ url, name }: { url: string; name: string }) {
  if (!url) return null
  return (
    <a
      className="spotify-link-back"
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      // Spotify's branding guidelines name the link wording: "Listen on Spotify" is one of them.
      aria-label={`Listen to ${name} on Spotify`}
      title="Listen on Spotify"
    >
      <ExternalLink size={13} aria-hidden="true" />
    </a>
  )
}

/** Spotify's own login page. my-states never sees the login itself. */
const SPOTIFY_LOGIN_URL = 'https://accounts.spotify.com/login'

/**
 * Longest length Spotify reports for a preview. Measured: 29,713 ms for a
 * preview of a 4:49 song, for a visitor not logged in.
 */
const previewLengthLimitMs = 31_000

/**
 * What this visit has learned from Spotify's player, kept outside any one
 * copy of the panel so a second Music panel, or the same one redrawn in
 * Editor mode, does not offer a login the visitor already has.
 */
export const visitPlayback = { wholeSongs: false }

/**
 * The footer's line in the focus view, where it is the only place the loaded
 * music is named, so it says which kind it is.
 */
function loadedMusicLabel(song: { name: string } | null, playlistName: string | null) {
  if (song) return `Song: ${song.name}`
  if (playlistName) return `Playlist: ${playlistName}`
  return 'No playlist loaded'
}

/**
 * A curated entry Spotify would not describe. It is shown only when the file
 * gave it a name to fall back on; without one there is nothing to put on a
 * card, and the entry is skipped.
 */
function fallbackSuggestion(entry: CuratedSpotifyPlaylist): SpotifyPlaylistSummary | null {
  if (!entry.name) return null
  return {
    id: entry.id,
    name: entry.name,
    uri: `spotify:playlist:${entry.id}`,
    url: `https://open.spotify.com/playlist/${entry.id}`,
    image: null,
    owner: 'Spotify',
    trackCount: 0,
  }
}
