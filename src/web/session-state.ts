import type {
  NimiAppScope,
  NimiAppSessionSnapshot,
  NimiScopeChangeReason,
  NimiShellEvents,
} from '@nimiplatform/app-shell'

const REVOCATION_REASON_CODES = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
])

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

export function isRevocationReasonCode(reasonCode: string | undefined): boolean {
  return typeof reasonCode === 'string' && REVOCATION_REASON_CODES.has(reasonCode)
}

function isExplicitSignOutSnapshot(snapshot: NimiAppSessionSnapshot | null): boolean {
  return snapshot?.runtime.status === 'disconnected' && snapshot.runtime.reason === 'signed-out'
}

function isRevokedSnapshot(snapshot: NimiAppSessionSnapshot | null): boolean {
  return Boolean(snapshot && (snapshot.pendingRevocation || isRevocationReasonCode(snapshot.issue?.reasonCode)))
}

export function deriveWebShellStateFromSnapshot(
  snapshot: NimiAppSessionSnapshot | null,
  scope: NimiAppScope | null,
): WebShellViewState {
  if (!snapshot) return EMPTY_WEB_SHELL_STATE
  if (isExplicitSignOutSnapshot(snapshot)) {
    return { viewKey: null, scope: null, retained: false, reason: 'signed-out', revoked: false }
  }
  if (isRevokedSnapshot(snapshot)) {
    return { viewKey: null, scope: null, retained: false, reason: 'revoked', revoked: true }
  }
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
  if (!snapshot.webView) {
    return EMPTY_WEB_SHELL_STATE
  }
  const activeScope =
    snapshot.runtime.status === 'connected' && !snapshot.runtime.scope.signal.aborted
      ? snapshot.runtime.scope
      : scope && !scope.signal.aborted
        ? scope
        : null
  if (activeScope) {
    return {
      viewKey: snapshot.webView.viewKey,
      scope: activeScope,
      retained: false,
      reason: 'connected',
      revoked: false,
    }
  }
  return {
    viewKey: snapshot.webView.viewKey,
    scope: null,
    retained: true,
    reason: 'transient-disconnect',
    revoked: false,
  }
}

export function reduceWebShellScopeChange(
  previous: WebShellViewState,
  detail: WebShellScopeChangeDetail,
  snapshot: NimiAppSessionSnapshot | null,
): WebShellViewState {
  const { scope, viewKey, retained, reason } = detail
  if (reason === 'revoked') {
    return { viewKey: null, scope: null, retained: false, reason: 'revoked', revoked: true }
  }
  if (reason === 'signed-out') {
    return { viewKey: null, scope: null, retained: false, reason: 'signed-out', revoked: false }
  }
  if (reason === 'manual-disconnect') {
    return { viewKey: null, scope: null, retained: false, reason: 'manual-disconnect', revoked: false }
  }
  if (reason === 'session-changed') {
    return { viewKey: null, scope: null, retained: false, reason: 'session-changed', revoked: false }
  }
  if (reason === 'transient-disconnect') {
    const canRetain =
      retained &&
      Boolean(viewKey) &&
      !previous.revoked &&
      (!snapshot ||
        (snapshot.identity.status === 'signed-in' &&
          !snapshot.identity.signal.aborted &&
          !isRevokedSnapshot(snapshot)))
    return canRetain
      ? { viewKey, scope: null, retained: true, reason: 'transient-disconnect', revoked: false }
      : { viewKey: null, scope: null, retained: false, reason: 'transient-disconnect', revoked: previous.revoked }
  }
  if (
    !scope ||
    scope.signal.aborted ||
    (snapshot &&
      (snapshot.identity.status !== 'signed-in' ||
        snapshot.identity.signal.aborted ||
        isRevokedSnapshot(snapshot)))
  ) {
    const revoked = Boolean(snapshot && isRevokedSnapshot(snapshot))
    return {
      viewKey: null,
      scope: null,
      retained: false,
      reason: revoked ? 'revoked' : 'session-changed',
      revoked,
    }
  }
  const nextViewKey = viewKey ?? snapshot?.webView?.viewKey ?? null
  if (!nextViewKey) {
    return { viewKey: null, scope: null, retained: false, reason: 'session-changed', revoked: false }
  }
  return {
    viewKey: nextViewKey,
    scope,
    retained: false,
    reason: 'connected',
    revoked: false,
  }
}

export function reduceWebShellRevoked(): WebShellViewState {
  return { viewKey: null, scope: null, retained: false, reason: 'revoked', revoked: true }
}

export function reduceWebShellStateChange(
  previous: WebShellViewState,
  snapshot: NimiAppSessionSnapshot | null,
  scope: NimiAppScope | null,
): WebShellViewState {
  if (isExplicitSignOutSnapshot(snapshot)) {
    return { viewKey: null, scope: null, retained: false, reason: 'signed-out', revoked: false }
  }
  if (isRevokedSnapshot(snapshot)) {
    return { viewKey: null, scope: null, retained: false, reason: 'revoked', revoked: true }
  }
  if (previous.revoked) {
    if (
      snapshot &&
      snapshot.identity.status === 'signed-in' &&
      !snapshot.identity.signal.aborted &&
      snapshot.runtime.status === 'connected' &&
      snapshot.webView &&
      !snapshot.runtime.scope.signal.aborted
    ) {
      return {
        viewKey: snapshot.webView.viewKey,
        scope: snapshot.runtime.scope,
        retained: false,
        reason: 'connected',
        revoked: false,
      }
    }
    return previous
  }
  return deriveWebShellStateFromSnapshot(snapshot, scope)
}
