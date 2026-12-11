import type { JsonValue } from '@nimiplatform/sdk/types'
import type { NimiLocalAppClient } from '@nimiplatform/sdk/app'
import { migrateActiveTask, type ActiveTask } from '../lib/generationTask'
import { referenceImageUrl } from '../lib/recipeImages'
import type {
  GenerationHistoryItem,
  GenerationSnapshot,
  RecipeState,
} from '../types/gallery'

export const NIMI_STUDIO_STORAGE_PATHS = {
  recipe: 'studio/recipe.json',
  history: 'studio/history.json',
  prompt: 'studio/prompt.json',
  activeTask: 'studio/active-task.json',
  preferences: 'studio/preferences.json',
} as const

export const NIMI_STORAGE_ASSET_PREFIX = 'nimi-storage-asset:'
const STUDIO_IMAGE_ASSET_DIR = 'studio/images'

export interface NimiStudioStorageScope {
  readonly client: Pick<NimiLocalAppClient, 'storage'>
  readonly signal: AbortSignal
  readonly viewKey?: string
}

export interface NimiStudioPreferences {
  safeMode: boolean
  stylePreset: string
}

export interface NimiStudioState {
  recipe: RecipeState
  history: GenerationHistoryItem[]
  customPrompt: string | null
  activeTask: ActiveTask | null
  preferences: NimiStudioPreferences
}

const EMPTY_RECIPE: RecipeState = { portrait: null, costume: null, pose: null, extraImages: [] }

interface ScopeRuntimeCache {
  dataUrlToRef: Map<string, string>
  refToDataUrl: Map<string, string>
  writtenPaths: Set<string>
  pendingReads: Map<string, Promise<string>>
  writeQueues: Map<string, Promise<void>>
}

const scopeCaches = new WeakMap<NimiStudioStorageScope, ScopeRuntimeCache>()

function getScopeCache(scope: NimiStudioStorageScope): ScopeRuntimeCache {
  let cache = scopeCaches.get(scope)
  if (!cache) {
    cache = {
      dataUrlToRef: new Map(),
      refToDataUrl: new Map(),
      writtenPaths: new Set(),
      pendingReads: new Map(),
      writeQueues: new Map(),
    }
    scopeCaches.set(scope, cache)
  }
  return cache
}

export function isNimiStorageAssetRef(url: string): boolean {
  return url.startsWith(NIMI_STORAGE_ASSET_PREFIX)
}

export function parseNimiStorageAssetPath(ref: string): string | null {
  if (!ref.startsWith(NIMI_STORAGE_ASSET_PREFIX)) return null
  const relativePath = ref.slice(NIMI_STORAGE_ASSET_PREFIX.length).trim()
  return relativePath || null
}

export function isStorageNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const record = error as {
    code?: unknown
    reasonCode?: unknown
    details?: { code?: unknown; reasonCode?: unknown }
  }
  const codes = [record.code, record.details?.code]
  const reasons = [record.reasonCode, record.details?.reasonCode]
  return (
    codes.includes('not-found') ||
    reasons.includes('APP_STORAGE_ENTRY_NOT_FOUND') ||
    reasons.includes('electron-standard-storage-json-not-found') ||
    reasons.includes('electron-standard-local-asset-not-found')
  )
}

function toStorageJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function serializeScopeWrite(
  scope: NimiStudioStorageScope,
  queueKey: string,
  operation: () => Promise<void>,
): Promise<void> {
  const cache = getScopeCache(scope)
  const previous = cache.writeQueues.get(queueKey) ?? Promise.resolve()
  const next = previous
    .catch(() => {})
    .then(async () => {
      scope.signal.throwIfAborted()
      await operation()
      scope.signal.throwIfAborted()
    })
  cache.writeQueues.set(queueKey, next)
  return next
}

async function readOptionalJson<T>(scope: NimiStudioStorageScope, relativePath: string): Promise<T | null> {
  scope.signal.throwIfAborted()
  try {
    const doc = await scope.client.storage.readJson(relativePath)
    scope.signal.throwIfAborted()
    return doc.value as T
  } catch (error) {
    if (scope.signal.aborted) {
      scope.signal.throwIfAborted()
    }
    if (isStorageNotFoundError(error)) {
      return null
    }
    throw error
  }
}

async function removeOptionalJson(scope: NimiStudioStorageScope, relativePath: string): Promise<void> {
  scope.signal.throwIfAborted()
  try {
    await scope.client.storage.removeJson(relativePath)
  } catch (error) {
    if (scope.signal.aborted) {
      scope.signal.throwIfAborted()
    }
    if (!isStorageNotFoundError(error)) {
      throw error
    }
  }
  scope.signal.throwIfAborted()
}

function extensionForMediaType(mediaType: string): string {
  const normalized = mediaType.split(';', 1)[0]?.trim().toLowerCase() || ''
  switch (normalized) {
    case 'image/png':
      return 'png'
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
    case 'image/gif':
      return 'gif'
    case 'image/avif':
      return 'avif'
    case 'image/svg+xml':
      return 'svg'
    default:
      return 'bin'
  }
}

function normalizeMediaType(mediaType: string | undefined): string {
  const clean = mediaType?.split(';', 1)[0]?.trim().toLowerCase()
  if (clean && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(clean)) {
    return clean
  }
  return 'image/png'
}

export function bytesToDataUrl(bytes: Uint8Array, mediaType: string): string {
  const cleanType = normalizeMediaType(mediaType)
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return `data:${cleanType};base64,${btoa(binary)}`
}

function decodeDataUrl(url: string): { bytes: Uint8Array<ArrayBuffer>; mediaType: string } {
  const comma = url.indexOf(',')
  if (comma === -1) throw new Error('无效的图片数据地址')
  const header = url.slice(5, comma)
  const payload = url.slice(comma + 1)
  const isBase64 = /;base64$/i.test(header)
  const mediaType = normalizeMediaType(header.replace(/;base64$/i, ''))
  if (isBase64) {
    const binary = atob(payload)
    const bytes = new Uint8Array(new ArrayBuffer(binary.length))
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return { bytes, mediaType }
  }
  const decoded = decodeURIComponent(payload)
  const encoded = new TextEncoder().encode(decoded)
  const bytes = new Uint8Array(new ArrayBuffer(encoded.byteLength))
  bytes.set(encoded)
  return { bytes, mediaType }
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function shouldExternalizeImageUrl(url: string): boolean {
  return (
    url.startsWith('data:image/') ||
    url.startsWith('blob:') ||
    url.startsWith('nimi-app-asset://media/')
  )
}

async function decodeExternalizableImage(
  url: string,
  signal: AbortSignal,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mediaType: string }> {
  if (url.startsWith('data:image/')) {
    return decodeDataUrl(url)
  }
  const fetchUrl = url.startsWith('nimi-app-asset://media/') ? url : referenceImageUrl(url)
  const response = await fetch(fetchUrl, { signal })
  if (!response.ok) throw new Error('图片下载失败')
  const blob = await response.blob()
  if (!blob.type.startsWith('image/')) throw new Error('引用不是图片')
  const buffer = await blob.arrayBuffer()
  signal.throwIfAborted()
  const bytes = new Uint8Array(new ArrayBuffer(buffer.byteLength))
  bytes.set(new Uint8Array(buffer))
  return { bytes, mediaType: normalizeMediaType(blob.type) }
}

export async function externalizeNimiImageUrl(
  scope: NimiStudioStorageScope,
  url: string,
): Promise<string> {
  scope.signal.throwIfAborted()
  if (!url || isNimiStorageAssetRef(url) || !shouldExternalizeImageUrl(url)) {
    return url
  }
  const cache = getScopeCache(scope)
  const cachedRef = cache.dataUrlToRef.get(url)
  if (cachedRef) {
    return cachedRef
  }

  const { bytes, mediaType } = await decodeExternalizableImage(url, scope.signal)
  scope.signal.throwIfAborted()
  const hash = await sha256Hex(bytes)
  scope.signal.throwIfAborted()
  const relativePath = `${STUDIO_IMAGE_ASSET_DIR}/${hash}.${extensionForMediaType(mediaType)}`
  const ref = `${NIMI_STORAGE_ASSET_PREFIX}${relativePath}`

  if (!cache.writtenPaths.has(relativePath)) {
    await scope.client.storage.assets.write({
      relativePath,
      body: bytes,
      mediaType,
      overwrite: true,
    })
    scope.signal.throwIfAborted()
    cache.writtenPaths.add(relativePath)
  }

  const canonicalDataUrl = url.startsWith('data:image/') ? url : bytesToDataUrl(bytes, mediaType)
  cache.dataUrlToRef.set(url, ref)
  cache.dataUrlToRef.set(canonicalDataUrl, ref)
  cache.refToDataUrl.set(ref, canonicalDataUrl)
  return ref
}

export async function materializeNimiImageUrl(
  scope: NimiStudioStorageScope,
  url: string,
): Promise<string> {
  scope.signal.throwIfAborted()
  const relativePath = parseNimiStorageAssetPath(url)
  if (!relativePath) {
    return url
  }
  const cache = getScopeCache(scope)
  const cached = cache.refToDataUrl.get(url)
  if (cached !== undefined) {
    return cached
  }
  const pending = cache.pendingReads.get(url)
  if (pending) {
    return await pending
  }

  const task = (async () => {
    try {
      const { asset, range, body } = await scope.client.storage.assets.read({ relativePath })
      scope.signal.throwIfAborted()
      const bytes = new Uint8Array(range.length)
      let offset = 0
      for await (const chunk of body) {
        scope.signal.throwIfAborted()
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      if (offset !== range.length) {
        throw new Error('图像资源读取不完整')
      }
      const dataUrl = bytesToDataUrl(bytes, asset.mediaType || 'image/png')
      cache.writtenPaths.add(relativePath)
      cache.refToDataUrl.set(url, dataUrl)
      cache.dataUrlToRef.set(dataUrl, url)
      return dataUrl
    } catch (error) {
      if (scope.signal.aborted) {
        scope.signal.throwIfAborted()
      }
      if (isStorageNotFoundError(error)) {
        return ''
      }
      throw error
    } finally {
      cache.pendingReads.delete(url)
    }
  })()

  cache.pendingReads.set(url, task)
  return await task
}

async function transformRecipeImages(
  recipe: RecipeState,
  mapper: (url: string) => Promise<string>,
): Promise<RecipeState> {
  const next = structuredClone(recipe)
  if (next.portrait) {
    next.portrait.原图 = await mapper(next.portrait.原图)
    next.portrait.缩略图 =
      next.portrait.source === 'upload' ? next.portrait.原图 : await mapper(next.portrait.缩略图)
  }
  if (next.costume) {
    next.costume.原图 = await mapper(next.costume.原图)
    if (next.costume.source === 'upload') {
      next.costume.缩略图 = next.costume.原图
      next.costume.预览图 = next.costume.原图
    } else {
      next.costume.缩略图 = await mapper(next.costume.缩略图)
      next.costume.预览图 = await mapper(next.costume.预览图)
    }
  }
  if (next.pose) {
    next.pose.原图 = await mapper(next.pose.原图)
    next.pose.缩略图 =
      next.pose.source === 'upload' ? next.pose.原图 : await mapper(next.pose.缩略图)
  }
  if (Array.isArray(next.extraImages)) {
    for (const image of next.extraImages) {
      image.url = await mapper(image.url)
    }
  }
  if (next.workflowImages) {
    for (const image of Object.values(next.workflowImages)) {
      image.url = await mapper(image.url)
    }
  }
  return next
}

function normalizeRecipeShape(raw: unknown): RecipeState {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(EMPTY_RECIPE)
  }
  const parsed = raw as Partial<RecipeState>
  return {
    imageOptions: parsed.imageOptions,
    portrait: parsed.portrait ?? null,
    costume: parsed.costume ?? null,
    pose: parsed.pose ?? null,
    workflowImages: parsed.workflowImages ?? {},
    ...(parsed.workflowImagesIdentity !== undefined
      ? { workflowImagesIdentity: parsed.workflowImagesIdentity }
      : {}),
    extraImages: Array.isArray(parsed.extraImages) ? parsed.extraImages : [],
  }
}

async function prepareSnapshotForStorage(
  scope: NimiStudioStorageScope,
  snapshot: GenerationSnapshot,
): Promise<GenerationSnapshot> {
  const next = structuredClone(snapshot)
  next.recipe = await transformRecipeImages(next.recipe, (url) => externalizeNimiImageUrl(scope, url))
  if (next.settings?.comfyuiParams) {
    next.settings.comfyuiParams.workflowJson = ''
  }
  return next
}

async function restoreSnapshotFromStorage(
  scope: NimiStudioStorageScope,
  snapshot: GenerationSnapshot,
  defaultWorkflowJson: string,
): Promise<GenerationSnapshot> {
  const next = structuredClone(snapshot)
  next.recipe = await transformRecipeImages(next.recipe, (url) => materializeNimiImageUrl(scope, url))
  if (next.settings?.comfyuiParams && !next.settings.comfyuiParams.workflowJson) {
    next.settings.comfyuiParams.workflowJson = defaultWorkflowJson
  }
  return next
}

export async function loadNimiStudioState(
  scope: NimiStudioStorageScope,
  defaults: {
    stylePreset: string
    defaultWorkflowJson: string
  },
): Promise<NimiStudioState> {
  scope.signal.throwIfAborted()
  const [rawRecipe, rawHistory, rawPrompt, rawTask, rawPrefs] = await Promise.all([
    readOptionalJson<unknown>(scope, NIMI_STUDIO_STORAGE_PATHS.recipe),
    readOptionalJson<unknown>(scope, NIMI_STUDIO_STORAGE_PATHS.history),
    readOptionalJson<unknown>(scope, NIMI_STUDIO_STORAGE_PATHS.prompt),
    readOptionalJson<unknown>(scope, NIMI_STUDIO_STORAGE_PATHS.activeTask),
    readOptionalJson<unknown>(scope, NIMI_STUDIO_STORAGE_PATHS.preferences),
  ])
  scope.signal.throwIfAborted()

  const recipe = await transformRecipeImages(normalizeRecipeShape(rawRecipe), (url) =>
    materializeNimiImageUrl(scope, url),
  )

  const historyInput = Array.isArray(rawHistory) ? (rawHistory as GenerationHistoryItem[]) : []
  const history: GenerationHistoryItem[] = []
  for (const item of historyInput) {
    scope.signal.throwIfAborted()
    const restored: GenerationHistoryItem = {
      ...structuredClone(item),
      imageUrl: await materializeNimiImageUrl(scope, item.imageUrl),
    }
    if (restored.snapshot) {
      restored.snapshot = await restoreSnapshotFromStorage(
        scope,
        restored.snapshot,
        defaults.defaultWorkflowJson,
      )
    }
    history.push(restored)
  }

  let customPrompt: string | null = null
  if (typeof rawPrompt === 'string') {
    customPrompt = rawPrompt
  } else if (rawPrompt && typeof rawPrompt === 'object') {
    const value = (rawPrompt as { customPrompt?: unknown }).customPrompt
    if (typeof value === 'string') {
      customPrompt = value
    }
  }

  let activeTask: ActiveTask | null = null
  if (rawTask && typeof rawTask === 'object') {
    const candidate = rawTask as ActiveTask
    if (candidate.provider === 'nimi') {
      const migrated = migrateActiveTask(candidate)
      if (migrated.snapshot) {
        migrated.snapshot = await restoreSnapshotFromStorage(
          scope,
          migrated.snapshot,
          defaults.defaultWorkflowJson,
        )
      }
      activeTask = migrated
    }
  }

  let safeMode = true
  let stylePreset = defaults.stylePreset
  if (rawPrefs && typeof rawPrefs === 'object') {
    const prefs = rawPrefs as { safeMode?: unknown; stylePreset?: unknown }
    if (typeof prefs.safeMode === 'boolean') {
      safeMode = prefs.safeMode
    }
    if (typeof prefs.stylePreset === 'string' && prefs.stylePreset.trim()) {
      stylePreset = prefs.stylePreset
    }
  }

  scope.signal.throwIfAborted()
  return {
    recipe,
    history,
    customPrompt,
    activeTask,
    preferences: { safeMode, stylePreset },
  }
}

export function saveNimiStudioRecipe(
  scope: NimiStudioStorageScope,
  recipe: RecipeState,
): Promise<void> {
  return serializeScopeWrite(scope, NIMI_STUDIO_STORAGE_PATHS.recipe, async () => {
    const prepared = await transformRecipeImages(recipe, (url) => externalizeNimiImageUrl(scope, url))
    scope.signal.throwIfAborted()
    await scope.client.storage.writeJson(NIMI_STUDIO_STORAGE_PATHS.recipe, toStorageJson(prepared))
  })
}

export function saveNimiStudioHistory(
  scope: NimiStudioStorageScope,
  history: GenerationHistoryItem[],
): Promise<void> {
  return serializeScopeWrite(scope, NIMI_STUDIO_STORAGE_PATHS.history, async () => {
    const prepared: GenerationHistoryItem[] = []
    for (const item of history) {
      scope.signal.throwIfAborted()
      const copy = structuredClone(item)
      copy.imageUrl = await externalizeNimiImageUrl(scope, copy.imageUrl)
      if (copy.snapshot) {
        copy.snapshot = await prepareSnapshotForStorage(scope, copy.snapshot)
      }
      prepared.push(copy)
    }
    scope.signal.throwIfAborted()
    await scope.client.storage.writeJson(NIMI_STUDIO_STORAGE_PATHS.history, toStorageJson(prepared))
  })
}

export function saveNimiStudioPrompt(
  scope: NimiStudioStorageScope,
  customPrompt: string | null,
): Promise<void> {
  return serializeScopeWrite(scope, NIMI_STUDIO_STORAGE_PATHS.prompt, async () => {
    if (customPrompt === null) {
      await removeOptionalJson(scope, NIMI_STUDIO_STORAGE_PATHS.prompt)
      return
    }
    await scope.client.storage.writeJson(
      NIMI_STUDIO_STORAGE_PATHS.prompt,
      toStorageJson({ customPrompt }),
    )
  })
}

export function saveNimiStudioActiveTask(
  scope: NimiStudioStorageScope,
  task: ActiveTask | null,
): Promise<void> {
  return serializeScopeWrite(scope, NIMI_STUDIO_STORAGE_PATHS.activeTask, async () => {
    if (task === null) {
      await removeOptionalJson(scope, NIMI_STUDIO_STORAGE_PATHS.activeTask)
      return
    }
    const copy = structuredClone(task)
    if (copy.snapshot) {
      copy.snapshot = await prepareSnapshotForStorage(scope, copy.snapshot)
    }
    scope.signal.throwIfAborted()
    await scope.client.storage.writeJson(NIMI_STUDIO_STORAGE_PATHS.activeTask, toStorageJson(copy))
  })
}

export function saveNimiStudioPreferences(
  scope: NimiStudioStorageScope,
  preferences: NimiStudioPreferences,
): Promise<void> {
  return serializeScopeWrite(scope, NIMI_STUDIO_STORAGE_PATHS.preferences, async () => {
    await scope.client.storage.writeJson(
      NIMI_STUDIO_STORAGE_PATHS.preferences,
      toStorageJson({
        safeMode: Boolean(preferences.safeMode),
        stylePreset: preferences.stylePreset,
      }),
    )
  })
}

function collectRecipeUrls(recipe: RecipeState | undefined, target: Set<string>): void {
  if (!recipe) return
  if (recipe.portrait) {
    target.add(recipe.portrait.原图)
    target.add(recipe.portrait.缩略图)
  }
  if (recipe.costume) {
    target.add(recipe.costume.原图)
    target.add(recipe.costume.缩略图)
    target.add(recipe.costume.预览图)
  }
  if (recipe.pose) {
    target.add(recipe.pose.原图)
    target.add(recipe.pose.缩略图)
  }
  for (const image of recipe.extraImages ?? []) {
    target.add(image.url)
  }
  for (const image of Object.values(recipe.workflowImages ?? {})) {
    target.add(image.url)
  }
}

export async function removeUnreferencedNimiAssets(
  scope: NimiStudioStorageScope,
  removedUrls: Iterable<string>,
  retained: {
    recipe: RecipeState
    history: GenerationHistoryItem[]
    activeTask: ActiveTask | null
  },
): Promise<void> {
  if (scope.signal.aborted) return
  const cache = getScopeCache(scope)
  const retainedUrls = new Set<string>()
  collectRecipeUrls(retained.recipe, retainedUrls)
  collectRecipeUrls(retained.activeTask?.snapshot?.recipe, retainedUrls)
  for (const item of retained.history) {
    retainedUrls.add(item.imageUrl)
    collectRecipeUrls(item.snapshot?.recipe, retainedUrls)
  }

  const retainedPaths = new Set<string>()
  for (const url of retainedUrls) {
    const ref = isNimiStorageAssetRef(url) ? url : cache.dataUrlToRef.get(url)
    const path = ref ? parseNimiStorageAssetPath(ref) : null
    if (path) retainedPaths.add(path)
  }

  const pathsToRemove = new Set<string>()
  for (const url of removedUrls) {
    const ref = isNimiStorageAssetRef(url) ? url : cache.dataUrlToRef.get(url)
    const path = ref ? parseNimiStorageAssetPath(ref) : null
    if (path && !retainedPaths.has(path)) {
      pathsToRemove.add(path)
    }
  }

  for (const path of pathsToRemove) {
    if (scope.signal.aborted) return
    try {
      await scope.client.storage.assets.remove(path)
    } catch (error) {
      if (!isStorageNotFoundError(error) && !scope.signal.aborted) {
        continue
      }
    }
    const ref = `${NIMI_STORAGE_ASSET_PREFIX}${path}`
    const cachedUrl = cache.refToDataUrl.get(ref)
    cache.writtenPaths.delete(path)
    cache.refToDataUrl.delete(ref)
    if (cachedUrl) {
      cache.dataUrlToRef.delete(cachedUrl)
    }
  }
}
