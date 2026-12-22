import assert from 'node:assert/strict'
import test from 'node:test'
import type { NimiAppScope, NimiAppSessionSnapshot } from '@nimiplatform/app-shell'
import { isStorageNotFoundError } from '../src/nimi/studio-storage'
import {
  deriveWebShellStateFromSnapshot,
  EMPTY_WEB_SHELL_STATE,
  reduceWebShellRevoked,
  reduceWebShellScopeChange,
  reduceWebShellStateChange,
} from '../src/web/session-state'

function createScope(viewKey: string): { scope: NimiAppScope; controller: AbortController } {
  const controller = new AbortController()
  const scope = {
    client: {} as NimiAppScope['client'],
    features: {
      modelSettings: true,
      localAgents: false,
      agentManagement: false,
      appStorage: true,
      appAssets: true,
      integration: true,
    } as unknown as NimiAppScope['features'],
    signal: controller.signal,
    viewKey,
  } satisfies NimiAppScope
  return { scope, controller }
}

function createSignedInSnapshot(options: {
  viewKey: string
  scope?: NimiAppScope | null
  runtimeStatus?: 'connected' | 'recovering' | 'disconnected' | 'unavailable'
  runtimeReason?: 'manual-disconnect' | 'signed-out'
  pendingRevocation?: boolean
  revoked?: boolean
  includeWebView?: boolean
}): { snapshot: NimiAppSessionSnapshot; identityController: AbortController } {
  const identityController = new AbortController()
  const scope = options.scope ?? null
  const runtimeStatus = options.runtimeStatus ?? (scope ? 'connected' : 'disconnected')
  const runtime: NimiAppSessionSnapshot['runtime'] =
    runtimeStatus === 'connected' && scope
      ? { status: 'connected', scope, displayName: 'Studio PC' }
      : runtimeStatus === 'recovering'
        ? { status: 'recovering', displayName: 'Studio PC' }
        : {
            status: runtimeStatus === 'unavailable' ? 'unavailable' : 'disconnected',
            displayName: 'Studio PC',
            ...(options.runtimeReason ? { reason: options.runtimeReason } : {}),
          }
  const snapshot: NimiAppSessionSnapshot = {
    identity: {
      status: 'signed-in',
      user: { displayName: 'Alice', accountId: 'acct-alice' },
      viewKey: 'identity-1',
      signal: identityController.signal,
    },
    runtime,
    busy: 'none',
    issue: null,
    pendingRevocation: options.pendingRevocation ?? false,
    revoked: options.revoked ?? false,
    view: options.includeWebView === false || options.revoked ? null : { viewKey: options.viewKey, scope },
    webView:
      options.includeWebView === false ? null : { viewKey: options.viewKey, scope },
  }
  return { snapshot, identityController }
}

test('transient disconnect retains viewKey and workspace draft; reconnect restores scope under the same viewKey', () => {
  const first = createScope('web-1-1')
  const connectedSnap = createSignedInSnapshot({ viewKey: 'web-1-1', scope: first.scope })

  let state = reduceWebShellScopeChange(
    EMPTY_WEB_SHELL_STATE,
    { scope: first.scope, viewKey: 'web-1-1', retained: false, reason: 'connected' },
    connectedSnap.snapshot,
  )
  assert.equal(state.viewKey, 'web-1-1')
  assert.equal(state.scope, first.scope)
  assert.equal(state.retained, false)
  assert.equal(state.revoked, false)

  // Transient disconnect: scope drops, viewKey is retained so Workspace stays mounted with user draft.
  first.controller.abort()
  const recoveringSnap = createSignedInSnapshot({
    viewKey: 'web-1-1',
    scope: null,
    runtimeStatus: 'recovering',
  })
  state = reduceWebShellScopeChange(
    state,
    { scope: null, viewKey: 'web-1-1', retained: true, reason: 'transient-disconnect' },
    recoveringSnap.snapshot,
  )
  assert.equal(state.viewKey, 'web-1-1')
  assert.equal(state.scope, null)
  assert.equal(state.retained, true)
  assert.equal(state.reason, 'transient-disconnect')
  assert.equal(state.revoked, false)

  // Matching state-change during recovery preserves the retained viewKey.
  state = reduceWebShellStateChange(state, recoveringSnap.snapshot)
  assert.equal(state.viewKey, 'web-1-1')
  assert.equal(state.scope, null)
  assert.equal(state.retained, true)

  // Reconnect restores a live scope on the exact same viewKey.
  const second = createScope('web-1-1')
  const reconnectedSnap = createSignedInSnapshot({ viewKey: 'web-1-1', scope: second.scope })
  state = reduceWebShellScopeChange(
    state,
    { scope: second.scope, viewKey: 'web-1-1', retained: true, reason: 'connected' },
    reconnectedSnap.snapshot,
  )
  assert.equal(state.viewKey, 'web-1-1')
  assert.equal(state.scope, second.scope)
  assert.equal(state.retained, false)
  assert.equal(state.reason, 'connected')
})

test('revocation unconditionally unmounts workspace, resists stale state-change, and explicit signed-out clears revocation', () => {
  const first = createScope('web-1-1')
  const connectedSnap = createSignedInSnapshot({ viewKey: 'web-1-1', scope: first.scope })
  let state = deriveWebShellStateFromSnapshot(connectedSnap.snapshot)
  assert.equal(state.viewKey, 'web-1-1')

  // Revocation event clears viewKey & scope immediately.
  state = reduceWebShellRevoked()
  assert.equal(state.viewKey, null)
  assert.equal(state.scope, null)
  assert.equal(state.retained, false)
  assert.equal(state.revoked, true)

  // A stale state-change with recovering webView must not reopen the revoked workspace.
  const staleRecovering = createSignedInSnapshot({
    viewKey: 'web-1-1',
    scope: null,
    runtimeStatus: 'recovering',
  })
  state = reduceWebShellStateChange(state, staleRecovering.snapshot)
  assert.equal(state.viewKey, null)
  assert.equal(state.revoked, true)

  // A late mount observes revocation even after the issue and pending flag have cleared.
  const pausedSnap = createSignedInSnapshot({
    viewKey: 'web-1-1',
    scope: first.scope,
    revoked: true,
    pendingRevocation: false,
  })
  const pausedDerived = deriveWebShellStateFromSnapshot(pausedSnap.snapshot)
  assert.equal(pausedDerived.viewKey, null)
  assert.equal(pausedDerived.revoked, true)

  // Explicit signed-out clears the revocation lock and keeps private workspace unmounted.
  const explicitSignOutSnapshot: NimiAppSessionSnapshot = {
    identity: { status: 'signed-out' },
    runtime: { status: 'disconnected', reason: 'signed-out' },
    busy: 'none',
    issue: null,
    pendingRevocation: false,
    webView: null,
    revoked: false,
    view: null,
  }
  const revokedSignOut = { ...explicitSignOutSnapshot, revoked: true }
  assert.equal(reduceWebShellStateChange(state, revokedSignOut).revoked, true)
  const clearedByState = reduceWebShellStateChange(state, explicitSignOutSnapshot)
  assert.equal(clearedByState.viewKey, null)
  assert.equal(clearedByState.scope, null)
  assert.equal(clearedByState.revoked, false)
  assert.equal(clearedByState.reason, 'signed-out')

  const clearedByScopeEvent = reduceWebShellScopeChange(
    state,
    { scope: null, viewKey: null, retained: false, reason: 'signed-out' },
    explicitSignOutSnapshot,
  )
  assert.equal(clearedByScopeEvent.viewKey, null)
  assert.equal(clearedByScopeEvent.revoked, false)
  assert.equal(clearedByScopeEvent.reason, 'signed-out')
})

test('manual disconnect and cross-account session-changed clear old viewKey cleanly', () => {
  const alice = createScope('web-alice-1')
  const aliceSnap = createSignedInSnapshot({ viewKey: 'web-alice-1', scope: alice.scope })
  let state = deriveWebShellStateFromSnapshot(aliceSnap.snapshot)
  assert.equal(state.viewKey, 'web-alice-1')

  // Manual disconnect drops viewKey and does not retain workspace.
  const manualDisconnectSnap = createSignedInSnapshot({
    viewKey: 'web-alice-1',
    scope: null,
    runtimeStatus: 'disconnected',
    runtimeReason: 'manual-disconnect',
    includeWebView: false,
  })
  const afterManual = reduceWebShellScopeChange(
    state,
    { scope: null, viewKey: null, retained: false, reason: 'manual-disconnect' },
    manualDisconnectSnap.snapshot,
  )
  assert.equal(afterManual.viewKey, null)
  assert.equal(afterManual.retained, false)
  assert.equal(afterManual.reason, 'manual-disconnect')

  // Cross-account session-changed clears old viewKey before mounting new account viewKey.
  state = reduceWebShellScopeChange(
    state,
    { scope: null, viewKey: null, retained: false, reason: 'session-changed' },
    null,
  )
  assert.equal(state.viewKey, null)
  assert.equal(state.scope, null)

  const bob = createScope('web-bob-1')
  const bobSnap = createSignedInSnapshot({ viewKey: 'web-bob-1', scope: bob.scope })
  state = reduceWebShellScopeChange(
    state,
    { scope: bob.scope, viewKey: 'web-bob-1', retained: false, reason: 'connected' },
    bobSnap.snapshot,
  )
  assert.equal(state.viewKey, 'web-bob-1')
  assert.equal(state.scope, bob.scope)
  assert.equal(state.revoked, false)
})

test('storage not-found predicate uses carrier-neutral SDK classification', () => {
  assert.equal(isStorageNotFoundError({ code: 'not-found' }), true)
  assert.equal(isStorageNotFoundError({ reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND' }), true)
  assert.equal(isStorageNotFoundError({ reasonCode: 'electron-standard-storage-json-not-found' }), true)
  assert.equal(isStorageNotFoundError({ grpcCode: 5 }), true)
  assert.equal(isStorageNotFoundError({ reasonCode: 'APP_STORAGE_UNAVAILABLE' }), false)
})
