/**
 * Whether Share sends a board as composed (Stage 1, Step 6B), or as saved,
 * as before.
 *
 * On (Step 6B, Policy B): P5/P10 were decided -- a received board's Music
 * keeps the size it was composed at (composition protection, App.tsx
 * composedRef) -- and the Policy B acceptance gate was met with Spotify's
 * real player. See
 * docs/stage-1-step-6B-shared-presentation-portability-implementation-report.md, section Q.
 *
 * Kept as a switch so composition-preserving sharing can be turned off in
 * one place. When the constant is off, development builds can still turn it
 * on with `window.__myStatesShareAsComposed`, for the browser tests.
 */
export const SHARE_AS_COMPOSED_APPROVED = true

export function shareAsComposed(): boolean {
  if (SHARE_AS_COMPOSED_APPROVED) return true
  return import.meta.env.DEV && (window as unknown as { __myStatesShareAsComposed?: boolean }).__myStatesShareAsComposed === true
}
