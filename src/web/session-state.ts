import type {
  NimiAppScope,
  NimiAppSessionSnapshot,
  NimiScopeChangeReason,
  NimiShellEvents,
} from '@nimiplatform/app-shell'

export type WebShellScopeChangeDetail = NimiShellEvents['nimi:scope-change']['detail']

export interface WebShellViewState {
  readonly viewKey: string | null
  readonly scope: NimiAppScope | null
  readonly retained: boolean
  readonly reason: NimiScopeChangeReason | null
  readonly revoked: boolean
}

export const EMPTY_WEB_SHELL_STATE: WebShellViewState = Object.freeze({
  viewKey: null,
  scope: null,
  retained: false,
  reason: null,
  revoked: false,
})

export function deriveWebShellStateFromSnapshot(
  snapshot: NimiAppSessionSnapshot | null,
): WebShellViewState {
  if (!snapshot) return EMPTY_WEB_SHELL_STATE
  if (snapshot.revoked) return reduceWebShellRevoked()
  if (snapshot.identity.status !== 'signed-in' || snapshot.identity.signal.aborted) {
    return {
      viewKey: null,
      scope: null,
      retained: false,
      reason: snapshot.identity.status === 'signed-out' ? 'signed-out' : null,
      revoked: false,
    }
  }
  if (snapshot.runtime.status === 'disconnected' && snapshot.runtime.reason === 'manual-disconnect') {
    return { viewKey: null, scope: null, retained: false, reason: 'manual-disconnect', revoked: false }
  }
  if (!snapshot.view) return EMPTY_WEB_SHELL_STATE
  const { viewKey, scope } = snapshot.view
  const liveScope = scope && !scope.signal.aborted ? scope : null
  return {
    viewKey,
    scope: liveScope,
    retained: !liveScope,
    reason: liveScope ? 'connected' : 'transient-disconnect',
    revoked: false,
  }
}

export function reduceWebShellScopeChange(
  previous: WebShellViewState,
  detail: WebShellScopeChangeDetail,
  snapshot: NimiAppSessionSnapshot | null,
): WebShellViewState {
  const { reason } = detail
  if (snapshot?.revoked || reason === 'revoked') return reduceWebShellRevoked()
  if (reason === 'signed-out' || reason === 'manual-disconnect' || reason === 'session-changed') {
    return { ...EMPTY_WEB_SHELL_STATE, reason }
  }
  return reduceWebShellStateChange(previous, snapshot)
}

export function reduceWebShellRevoked(): WebShellViewState {
  return { viewKey: null, scope: null, retained: false, reason: 'revoked', revoked: true }
}

export function reduceWebShellStateChange(
  previous: WebShellViewState,
  snapshot: NimiAppSessionSnapshot | null,
): WebShellViewState {
  const next = deriveWebShellStateFromSnapshot(snapshot)
  if (previous.revoked && next.retained) return previous
  return next
}
