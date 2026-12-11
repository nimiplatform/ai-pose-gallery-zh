import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'
import type { JsonValue } from '@nimiplatform/sdk/types'
import type {
  NimiAppRuntimeStorageDocument,
  NimiLocalAppAssetRecord,
  NimiLocalAppAssetsClient,
  NimiLocalAppClient,
} from '@nimiplatform/sdk/app'
import {
  loadNimiStudioState,
  NIMI_STORAGE_ASSET_PREFIX,
  NIMI_STUDIO_STORAGE_PATHS,
  removeUnreferencedNimiAssets,
  saveNimiStudioActiveTask,
  saveNimiStudioHistory,
  saveNimiStudioPreferences,
  saveNimiStudioPrompt,
  saveNimiStudioRecipe,
  type NimiStudioStorageScope,
} from '../src/nimi/studio-storage'
import { snapshotGeneration } from '../src/lib/generationSnapshot'
import { uploadedReferences } from '../src/lib/recipeImages'
import { sameComposition } from '../src/lib/submittedReferences'
import { DEFAULT_API_CONFIG } from '../src/store/studioConfig'
import type { GenerationHistoryItem, RecipeState } from '../src/types/gallery'
import type { ActiveTask } from '../src/lib/generationTask'

const MAX_JSON_BYTES = 256 * 1024

interface DesktopIdentityWithoutAccountId {
  readonly status: 'signed-in'
  readonly user: {
    readonly handle: string
    readonly displayName: string
    readonly avatarUrl: string | null
  }
}

interface FakeStorageBacking {
  readonly jsonDocs: Map<string, string>
  readonly assets: Map<string, { bytes: Uint8Array; mediaType: string; record: NimiLocalAppAssetRecord }>
  readDelayMs: number
  writeDelayMs: number
  failNextRead?: Error
}

function notFoundError(kind: 'json' | 'asset', path: string): Error & { code: string; reasonCode: string } {
  const err = new Error(`Missing ${kind}: ${path}`) as Error & { code: string; reasonCode: string }
  err.code = 'not-found'
  err.reasonCode = 'APP_STORAGE_ENTRY_NOT_FOUND'
  return err
}

function assertStrictJson(value: unknown, path: string): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number' && Number.isFinite(value)) return
  if (Array.isArray(value)) {
    for (const item of value) assertStrictJson(item, path)
    return
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) {
        throw new Error(`SDK_LOCAL_APP_STORAGE_VALUE_INVALID: undefined property "${k}" in ${path}`)
      }
      assertStrictJson(v, path)
    }
    return
  }
  throw new Error(`SDK_LOCAL_APP_STORAGE_VALUE_INVALID in ${path}`)
}

async function toBytes(body: Parameters<NimiLocalAppAssetsClient['write']>[0]['body']): Promise<Uint8Array> {
  if (body instanceof Uint8Array) return new Uint8Array(body)
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    return new Uint8Array(await body.arrayBuffer())
  }
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of body) {
    chunks.push(new Uint8Array(chunk))
    total += chunk.byteLength
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function createFakeNimiStorage(): {
  storage: NimiLocalAppClient['storage']
  backing: FakeStorageBacking
} {
  const backing: FakeStorageBacking = {
    jsonDocs: new Map(),
    assets: new Map(),
    readDelayMs: 0,
    writeDelayMs: 0,
  }

  const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve())

  const assets: NimiLocalAppAssetsClient = {
    async stat(relativePath) {
      const entry = backing.assets.get(relativePath)
      if (!entry) throw notFoundError('asset', relativePath)
      return entry.record
    },
    async list({ prefix }) {
      const matched = Array.from(backing.assets.values())
        .map((e) => e.record)
        .filter((r) => !prefix || r.relativePath.startsWith(prefix))
        .sort((a, b) => a.relativePath.localeCompare(b.relativePath))
      return { assets: matched, nextCursor: '' }
    },
    async write({ relativePath, body, mediaType, overwrite }) {
      await sleep(backing.writeDelayMs)
      if (!overwrite && backing.assets.has(relativePath)) {
        throw new Error(`Asset already exists: ${relativePath}`)
      }
      const bytes = await toBytes(body)
      const sha256 = `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`
      const now = new Date().toISOString()
      const record: NimiLocalAppAssetRecord = {
        relativePath,
        mediaType: mediaType || 'application/octet-stream',
        sizeBytes: bytes.byteLength,
        sha256,
        createdAt: now,
        updatedAt: now,
      }
      backing.assets.set(relativePath, { bytes, mediaType: record.mediaType!, record })
      return record
    },
    async read({ relativePath, offset = 0, length }) {
      await sleep(backing.readDelayMs)
      const entry = backing.assets.get(relativePath)
      if (!entry) throw notFoundError('asset', relativePath)
      const sliceLen = length ?? entry.bytes.byteLength - offset
      const slice = entry.bytes.subarray(offset, offset + sliceLen)
      return {
        asset: entry.record,
        range: { offset, length: slice.byteLength, totalSize: entry.bytes.byteLength },
        body: {
          async *[Symbol.asyncIterator]() {
            if (slice.byteLength > 0) yield new Uint8Array(slice)
          },
        },
      }
    },
    async remove(relativePath) {
      return { removed: backing.assets.delete(relativePath) }
    },
    async move({ from, to, overwrite }) {
      const entry = backing.assets.get(from)
      if (!entry) throw notFoundError('asset', from)
      if (!overwrite && backing.assets.has(to)) throw new Error(`Asset exists: ${to}`)
      const nextRecord = { ...entry.record, relativePath: to, updatedAt: new Date().toISOString() }
      backing.assets.set(to, { ...entry, record: nextRecord })
      backing.assets.delete(from)
      return nextRecord
    },
    async reveal() {
      return { revealed: true }
    },
    async adoptArtifact() {
      throw new Error('adoptArtifact not used in storage test')
    },
  }

  const storage: NimiLocalAppClient['storage'] = {
    async readJson(relativePath): Promise<NimiAppRuntimeStorageDocument> {
      await sleep(backing.readDelayMs)
      if (backing.failNextRead) {
        const err = backing.failNextRead
        backing.failNextRead = undefined
        throw err
      }
      if (!relativePath.endsWith('.json')) {
        throw new Error(`SDK_LOCAL_APP_STORAGE_PATH_INVALID: ${relativePath}`)
      }
      const raw = backing.jsonDocs.get(relativePath)
      if (raw === undefined) throw notFoundError('json', relativePath)
      return { value: JSON.parse(raw) as JsonValue, sizeBytes: Buffer.byteLength(raw, 'utf8') }
    },
    async writeJson(relativePath, value): Promise<NimiAppRuntimeStorageDocument> {
      await sleep(backing.writeDelayMs)
      if (!relativePath.endsWith('.json')) {
        throw new Error(`SDK_LOCAL_APP_STORAGE_PATH_INVALID: ${relativePath}`)
      }
      assertStrictJson(value, relativePath)
      const encoded = JSON.stringify(value)
      const sizeBytes = Buffer.byteLength(encoded, 'utf8')
      if (sizeBytes > MAX_JSON_BYTES) {
        throw new Error(`APP_STORAGE_QUOTA_EXCEEDED: ${relativePath} (${sizeBytes} bytes)`)
      }
      backing.jsonDocs.set(relativePath, encoded)
      return { value: JSON.parse(encoded) as JsonValue, sizeBytes }
    },
    async removeJson(relativePath) {
      await sleep(backing.writeDelayMs)
      return { removed: backing.jsonDocs.delete(relativePath) }
    },
    assets,
  }

  return { storage, backing }
}

function createDesktopAccountScope(
  identity: DesktopIdentityWithoutAccountId,
  storage: NimiLocalAppClient['storage'],
  viewKey: string,
): { scope: NimiStudioStorageScope; controller: AbortController; identity: DesktopIdentityWithoutAccountId } {
  // Desktop Shell snapshot.identity.user never includes accountId; verify runtime contract explicitly.
  assert.equal('accountId' in identity.user, false)
  const controller = new AbortController()
  const scope: NimiStudioStorageScope = {
    client: { storage },
    signal: controller.signal,
    viewKey,
  }
  return { scope, controller, identity }
}

function withBrowserStorageForbidden<T>(fn: () => Promise<T>): Promise<T> {
  const prevIndexedDb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  const prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const fail = (name: string) => {
    throw new Error(`Nimi mode must not touch ${name}`)
  }
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    get: () => fail('indexedDB'),
  })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get: () => fail('localStorage'),
  })
  return fn().finally(() => {
    if (prevIndexedDb) Object.defineProperty(globalThis, 'indexedDB', prevIndexedDb)
    else delete (globalThis as Record<string, unknown>).indexedDB
    if (prevLocalStorage) Object.defineProperty(globalThis, 'localStorage', prevLocalStorage)
    else delete (globalThis as Record<string, unknown>).localStorage
  })
}

// Minimal valid 1x1 PNG data URLs with distinct payloads
const PNG_ALICE_REF = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_ALICE_GEN = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const PNG_BOB_GEN = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

test('Nimi Desktop scopes without accountId isolate canonical studio data and image assets with zero IndexedDB/localStorage access', async () => {
  await withBrowserStorageForbidden(async () => {
    const aliceStore = createFakeNimiStorage()
    const bobStore = createFakeNimiStorage()

    const aliceDesktop = createDesktopAccountScope(
      { status: 'signed-in', user: { handle: 'alice', displayName: 'Alice', avatarUrl: null } },
      aliceStore.storage,
      'view-alice-1',
    )
    const bobDesktop = createDesktopAccountScope(
      { status: 'signed-in', user: { handle: 'bob', displayName: 'Bob', avatarUrl: null } },
      bobStore.storage,
      'view-bob-1',
    )

    // Save Alice's full canonical studio state (recipe with uploaded image, history with generated image, prompt, active task, preferences).
    const aliceUploadedPortrait = uploadedReferences('alice-face.png', PNG_ALICE_REF, 1, 1, 68).portrait
    const aliceRecipe: RecipeState = {
      imageOptions: { aspectRatio: '3:4', seed: 42, negativePrompt: 'mist' },
      portrait: aliceUploadedPortrait,
      costume: null,
      pose: null,
      extraImages: [{ id: 'extra-1', name: 'ref', url: PNG_ALICE_REF }],
    }
    const aliceSnapshot = await snapshotGeneration(aliceRecipe, DEFAULT_API_CONFIG, 'Alice custom prompt')
    const aliceHistory: GenerationHistoryItem[] = [
      {
        id: 'nimi:job-alice-1',
        createdAt: 1700000000000,
        origin: 'desktop',
        provider: 'nimi',
        model: 'flux-dev',
        prompt: 'Alice custom prompt',
        imageUrl: PNG_ALICE_GEN,
        recipeSummary: 'alice-face.png',
        snapshot: aliceSnapshot,
      },
    ]
    const aliceTask: ActiveTask = {
      origin: 'desktop',
      provider: 'nimi',
      prompt: 'Alice pending prompt',
      summary: 'alice-face.png',
      task: { provider: 'nimi', jobId: 'job-pending-alice' },
      snapshot: aliceSnapshot,
    }

    await saveNimiStudioRecipe(aliceDesktop.scope, aliceRecipe)
    await saveNimiStudioHistory(aliceDesktop.scope, aliceHistory)
    await saveNimiStudioPrompt(aliceDesktop.scope, 'Alice custom prompt')
    await saveNimiStudioActiveTask(aliceDesktop.scope, aliceTask)
    await saveNimiStudioPreferences(aliceDesktop.scope, { safeMode: false, stylePreset: 'anime' })

    // Verify bounded JSON documents store asset references (never raw base64 images).
    const rawRecipeDoc = aliceStore.backing.jsonDocs.get(NIMI_STUDIO_STORAGE_PATHS.recipe)!
    const rawHistoryDoc = aliceStore.backing.jsonDocs.get(NIMI_STUDIO_STORAGE_PATHS.history)!
    const rawTaskDoc = aliceStore.backing.jsonDocs.get(NIMI_STUDIO_STORAGE_PATHS.activeTask)!
    assert.ok(rawRecipeDoc.includes(NIMI_STORAGE_ASSET_PREFIX))
    assert.equal(rawRecipeDoc.includes('data:image/'), false)
    assert.ok(rawHistoryDoc.includes(NIMI_STORAGE_ASSET_PREFIX))
    assert.equal(rawHistoryDoc.includes('data:image/'), false)
    assert.equal(rawTaskDoc.includes('data:image/'), false)
    // Content-addressed dedup: PNG_ALICE_REF (in recipe + extraImages + snapshot) + PNG_ALICE_GEN = 2 assets total.
    assert.equal(aliceStore.backing.assets.size, 2)

    // Account B loads from its own storage -> completely clean defaults, zero leakage from Alice!
    const bobInitial = await loadNimiStudioState(bobDesktop.scope, {
      stylePreset: DEFAULT_API_CONFIG.stylePreset,
      defaultWorkflowJson: DEFAULT_API_CONFIG.comfyuiParams.workflowJson,
    })
    assert.equal(bobInitial.recipe.portrait, null)
    assert.deepEqual(bobInitial.history, [])
    assert.equal(bobInitial.customPrompt, null)
    assert.equal(bobInitial.activeTask, null)
    assert.deepEqual(bobInitial.preferences, { safeMode: true, stylePreset: DEFAULT_API_CONFIG.stylePreset })

    // Bob writes his own data.
    await saveNimiStudioPrompt(bobDesktop.scope, 'Bob prompt')
    await saveNimiStudioHistory(bobDesktop.scope, [
      {
        id: 'nimi:job-bob-1',
        createdAt: 1700000005000,
        origin: 'desktop',
        provider: 'nimi',
        model: 'sdxl',
        prompt: 'Bob prompt',
        imageUrl: PNG_BOB_GEN,
        recipeSummary: 'bob',
      },
    ])
    assert.equal(bobStore.backing.assets.size, 1)

    // Fresh scope for Alice (simulating app reload or switching back to Alice) restores exact state & images!
    aliceDesktop.controller.abort()
    const aliceReload = createDesktopAccountScope(
      { status: 'signed-in', user: { handle: 'alice', displayName: 'Alice', avatarUrl: null } },
      aliceStore.storage,
      'view-alice-2',
    )
    const restoredAlice = await loadNimiStudioState(aliceReload.scope, {
      stylePreset: DEFAULT_API_CONFIG.stylePreset,
      defaultWorkflowJson: DEFAULT_API_CONFIG.comfyuiParams.workflowJson,
    })
    assert.equal(restoredAlice.customPrompt, 'Alice custom prompt')
    assert.deepEqual(restoredAlice.preferences, { safeMode: false, stylePreset: 'anime' })
    assert.equal(restoredAlice.recipe.portrait?.原图, PNG_ALICE_REF)
    assert.equal(restoredAlice.recipe.extraImages?.[0]?.url, PNG_ALICE_REF)
    assert.equal(restoredAlice.history.length, 1)
    assert.equal(restoredAlice.history[0].imageUrl, PNG_ALICE_GEN)
    assert.deepEqual(restoredAlice.recipe.imageOptions, aliceRecipe.imageOptions)
    assert.equal(sameComposition(restoredAlice.history[0].snapshot!.recipe, restoredAlice.recipe), true)
    assert.equal(restoredAlice.activeTask?.task?.provider, 'nimi')
    assert.equal(restoredAlice.activeTask?.task?.provider === 'nimi' ? restoredAlice.activeTask.task.jobId : '', 'job-pending-alice')

    // Clearing prompt & activeTask removes their JSON documents cleanly, and removing history prunes unreferenced generated asset only.
    await saveNimiStudioPrompt(aliceReload.scope, null)
    await saveNimiStudioActiveTask(aliceReload.scope, null)
    assert.equal(aliceStore.backing.jsonDocs.has(NIMI_STUDIO_STORAGE_PATHS.prompt), false)
    assert.equal(aliceStore.backing.jsonDocs.has(NIMI_STUDIO_STORAGE_PATHS.activeTask), false)

    await saveNimiStudioHistory(aliceReload.scope, [])
    await removeUnreferencedNimiAssets(aliceReload.scope, [PNG_ALICE_GEN, PNG_ALICE_REF], {
      recipe: restoredAlice.recipe,
      history: [],
      activeTask: null,
    })
    // Generated image removed, uploaded reference still used by recipe is preserved!
    assert.equal(aliceStore.backing.assets.size, 1)
  })
})

test('aborted scope signal prevents stale cross-account writes and reads', async () => {
  await withBrowserStorageForbidden(async () => {
    const aliceStore = createFakeNimiStorage()
    aliceStore.backing.writeDelayMs = 20

    const aliceDesktop = createDesktopAccountScope(
      { status: 'signed-in', user: { handle: 'alice', displayName: 'Alice', avatarUrl: null } },
      aliceStore.storage,
      'view-alice-abort',
    )

    // Pre-aborted scope rejects before writing anything.
    aliceDesktop.controller.abort(new Error('account switched'))
    await assert.rejects(() => saveNimiStudioPrompt(aliceDesktop.scope, 'stale prompt'))
    assert.equal(aliceStore.backing.jsonDocs.size, 0)

    // In-flight write aborted mid-flight rejects after abort.
    const aliceDesktop2 = createDesktopAccountScope(
      { status: 'signed-in', user: { handle: 'alice', displayName: 'Alice', avatarUrl: null } },
      aliceStore.storage,
      'view-alice-abort-2',
    )
    const pendingWrite = saveNimiStudioPreferences(aliceDesktop2.scope, { safeMode: false, stylePreset: 'anime' })
    const queuedWrite = saveNimiStudioPreferences(aliceDesktop2.scope, { safeMode: true, stylePreset: 'realistic' })
    aliceDesktop2.controller.abort(new Error('signed out'))
    await assert.rejects(() => pendingWrite)
    await assert.rejects(() => queuedWrite)
  })
})

test('non-not-found storage failures propagate instead of silently hydrating empty state', async () => {
  await withBrowserStorageForbidden(async () => {
    const store = createFakeNimiStorage()
    store.backing.failNextRead = Object.assign(new Error('storage offline'), {
      reasonCode: 'APP_STORAGE_UNAVAILABLE',
    })
    const desktop = createDesktopAccountScope(
      { status: 'signed-in', user: { handle: 'alice', displayName: 'Alice', avatarUrl: null } },
      store.storage,
      'view-alice-err',
    )
    await assert.rejects(
      () =>
        loadNimiStudioState(desktop.scope, {
          stylePreset: DEFAULT_API_CONFIG.stylePreset,
          defaultWorkflowJson: DEFAULT_API_CONFIG.comfyuiParams.workflowJson,
        }),
      /storage offline/,
    )
  })
})
