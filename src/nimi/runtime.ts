import { useSyncExternalStore } from 'react'
import {
  ensureNimiShellMounted,
  getNimiShell,
  openDesktopIntent,
  type NimiAppScope,
  type NimiShellBootstrap,
  type NimiShellElement,
} from '@nimiplatform/app-shell/runtime'
import {
  createNimiLocalAppRuntimeScenarioJobClient,
  type NimiLocalAppClient,
} from '@nimiplatform/sdk/app'
import {
  buildNimiRuntimeScenarioJobIdentity,
  runNimiRuntimeImageGeneration,
} from '@nimiplatform/sdk/features/generation'
import { observeNimiRuntimeScenarioJob } from '@nimiplatform/sdk/runtime'
import {
  ScenarioType,
  type ScenarioArtifact,
  type ScenarioJob,
} from '@nimiplatform/sdk/runtime/generated'
import { asNimiError, createNimiClientId, ReasonCode } from '@nimiplatform/sdk/types'
import { blobDataUrl } from '@/lib/persistentImages'
import { submittedReferences } from '@/lib/submittedReferences'
import { referenceImageUrl } from '@/lib/recipeImages'
import type { RecipeState } from '@/types/gallery'
import { t } from '@/i18n'
import { runtimeReferenceImage } from './reference-image'
import { imageGenerationFailureMessage } from './image-generation-error'

export const isNimiManaged = import.meta.env.MODE === 'nimi'
export const appId = 'io.github.nimiplatform.ai-pose-gallery-zh'
export const imageSlotId = 'main'

const DESKTOP_SHELL_BOOTSTRAP: NimiShellBootstrap = {
  appId,
  displayName: 'Pose & Character Atlas',
  surfaceTone: 'auto',
  accessMode: 'auth-required',
  carrier: 'native',
  aiSlots: [
    {
      slotId: imageSlotId,
      capabilityContract: 'image.generate',
      label: 'Image Model',
      description: 'Generate character reference artwork from prompts and selected reference images.',
      required: true,
    },
  ],
}

let desktopShellInitialized = false

export function initNimiDesktopShell(): NimiShellElement | null {
  if (!isNimiManaged || typeof document === 'undefined') return null
  if (!document.getElementById('nimi-shell-bootstrap')) {
    const script = document.createElement('script')
    script.id = 'nimi-shell-bootstrap'
    script.type = 'application/json'
    script.textContent = JSON.stringify(DESKTOP_SHELL_BOOTSTRAP)
    ;(document.head ?? document.documentElement).appendChild(script)
  }
  const shell = ensureNimiShellMounted(document)
  if (!desktopShellInitialized && typeof window !== 'undefined') {
    desktopShellInitialized = true
    window.addEventListener('pagehide', () => getNimiShell()?.session?.dispose(), { once: true })
  }
  return shell
}

export function getDesktopRuntimeScope(): NimiAppScope<NimiLocalAppClient> | null {
  if (!isNimiManaged) return null
  const runtime = getNimiShell()?.snapshot.runtime
  if (runtime?.status !== 'connected') return null
  return runtime.scope as NimiAppScope<NimiLocalAppClient>
}

export function subscribeNimiDesktopShell(listener: () => void): () => void {
  if (!isNimiManaged || typeof document === 'undefined') return () => {}
  const onEvent = () => listener()
  document.addEventListener('nimi:ready', onEvent)
  document.addEventListener('nimi:state-change', onEvent)
  document.addEventListener('nimi:scope-change', onEvent)
  return () => {
    document.removeEventListener('nimi:ready', onEvent)
    document.removeEventListener('nimi:state-change', onEvent)
    document.removeEventListener('nimi:scope-change', onEvent)
  }
}

const ready = () => !isNimiManaged || getDesktopRuntimeScope() !== null
const emptySubscription = () => () => {}

export function getNimiAccountId(): string | null {
  if (!isNimiManaged) return null
  const identity = getNimiShell()?.snapshot.identity
  if (identity?.status !== 'signed-in') return null
  return identity.user?.accountId?.trim() || null
}

export function useNimiRuntimeReady() {
  return useSyncExternalStore(isNimiManaged ? subscribeNimiDesktopShell : emptySubscription, ready)
}

export function useNimiDesktopScope(): NimiAppScope<NimiLocalAppClient> | null {
  return useSyncExternalStore(
    isNimiManaged ? subscribeNimiDesktopShell : emptySubscription,
    getDesktopRuntimeScope,
  )
}

export function useNimiAccountId(): string | null {
  return useSyncExternalStore(
    isNimiManaged ? subscribeNimiDesktopShell : emptySubscription,
    getNimiAccountId,
  )
}

const STORAGE_NAMESPACE_PATH = 'studio-storage-namespace.json'

export async function resolveNimiAccountStorageKey(
  scope: NimiAppScope<NimiLocalAppClient>,
  directAccountId?: string | null,
): Promise<string> {
  const explicit = directAccountId?.trim() || getNimiAccountId()
  if (explicit) return explicit
  scope.signal.throwIfAborted()
  const existing = await scope.client.storage.readJson(STORAGE_NAMESPACE_PATH)
  scope.signal.throwIfAborted()
  const stored = existing.exists && existing.value && typeof existing.value === 'object'
    ? (existing.value as { namespace?: unknown }).namespace
    : undefined
  if (typeof stored === 'string' && stored.trim()) {
    return stored.trim()
  }
  const namespace = crypto.randomUUID()
  await scope.client.storage.writeJson(STORAGE_NAMESPACE_PATH, { namespace })
  scope.signal.throwIfAborted()
  return namespace
}

function runtimeScope(): NimiAppScope<NimiLocalAppClient> {
  const scope = getDesktopRuntimeScope()
  if (!scope) throw new Error(t('请在 Nimi Home 检查登录状态和本应用的访问权限。'))
  scope.signal.throwIfAborted()
  return scope
}

export async function openImageModelSettings() {
  await openDesktopIntent({
    requestId: createNimiClientId('desktop-open'),
    intent: { kind: 'open-apps', appId, section: 'ai-models' },
  })
}

function localizedImageError(cause: unknown) {
  const error = asNimiError(cause, {
    reasonCode: ReasonCode.RUNTIME_CALL_FAILED,
    actionHint: 'inspect_runtime_image_execution',
    source: 'runtime',
  })
  error.message = imageGenerationFailureMessage(error.message)
  return error
}

export async function generateNimiCharacterImage(input: {
  recipe: RecipeState
  prompt: string
  signal: AbortSignal
  captureJob: (jobId: string) => Promise<void>
}) {
  const { client, signal: accountSignal } = runtimeScope()
  const signal = AbortSignal.any([accountSignal, input.signal])
  const images = submittedReferences(input.recipe)
  if (images.length > 14) throw new Error(t('每次最多可提交 14 张参考图。'))

  const artifactIds: string[] = []
  for (const { url } of images) {
    const response = await fetch(referenceImageUrl(url), { signal })
    if (!response.ok) throw new Error(t('参考图读取失败。'))
    const { blob: image, mimeType } = await runtimeReferenceImage(await response.blob())
    const bytes = new Uint8Array(await image.arrayBuffer())
    signal.throwIfAborted()
    const { artifactId } = await client.ai.artifacts.upload({ mimeType, bytes })
    artifactIds.push(artifactId)
  }

  const slotSelection = { slotId: imageSlotId } as const
  const ai = createNimiLocalAppRuntimeScenarioJobClient(client.ai, { selection: slotSelection })
  const identity = buildNimiRuntimeScenarioJobIdentity({
    appId,
    capabilityId: 'image.generate',
    scenarioId: 'character-composition',
  })

  try {
    const result = await runNimiRuntimeImageGeneration({
      head: {
        appId,
        slotId: imageSlotId,
        selection: slotSelection,
      },
      prompt: input.prompt,
      ...(artifactIds.length > 0
        ? {
            inputs: artifactIds.map((artifactId) => ({
              role: 'reference' as const,
              ref: { artifactId },
              mediaKind: 'image' as const,
            })),
          }
        : {}),
      requestId: identity.requestId,
      idempotencyKey: identity.idempotencyKey,
      labels: {
        scenarioId: 'character-composition',
        surfaceId: 'studio',
      },
      observationSignal: signal,
      runtime: {
        ai: {
          ...ai,
          async submitScenarioJob(request, options) {
            signal.throwIfAborted()
            const submitted = await ai.submitScenarioJob(request, options)
            if (submitted.job?.jobId) await input.captureJob(submitted.job.jobId)
            return submitted
          },
        },
      },
    })
    return await imageResult(result, client, signal)
  } catch (cause) {
    throw localizedImageError(cause)
  }
}

export async function resumeNimiCharacterImage(jobId: string, trackingSignal: AbortSignal) {
  const scope = runtimeScope()
  const signal = AbortSignal.any([scope.signal, trackingSignal])
  try {
    const result = await observeNimiRuntimeScenarioJob({
      ai: createNimiLocalAppRuntimeScenarioJobClient(scope.client.ai, {
        selection: { slotId: imageSlotId },
      }),
      jobId,
      scenarioType: ScenarioType.IMAGE_GENERATE,
      signal,
    })
    return await imageResult(result, scope.client, signal)
  } catch (cause) {
    throw localizedImageError(cause)
  }
}

async function imageResult(
  result: { readonly artifacts: readonly ScenarioArtifact[]; readonly job: ScenarioJob },
  client: NimiLocalAppClient,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const artifact = result.artifacts[0]
  if (!artifact || (!artifact.artifactId && artifact.bytes.length === 0)) {
    throw new Error(t('生成任务没有返回可保存的图片。'))
  }

  let imageUrl: string
  if (artifact.bytes.length > 0) {
    const mimeType = artifact.mimeType?.trim() || 'image/png'
    imageUrl = await blobDataUrl(new Blob([new Uint8Array(artifact.bytes)], { type: mimeType }))
  } else {
    const asset = await client.storage.assets.adoptArtifact({
      artifactId: artifact.artifactId,
      relativePath: `studio-results/${crypto.randomUUID()}.asset`,
      overwrite: false,
    })
    try {
      imageUrl = await readAdoptedImage(client.storage.assets, asset.relativePath, artifact.mimeType, signal)
    } finally {
      await client.storage.assets.remove(asset.relativePath)
    }
  }

  signal.throwIfAborted()
  return {
    imageUrl,
    providerUsed: 'nimi' as const,
    modelUsed: result.job.modelResolved?.trim() || 'Nimi Runtime',
  }
}

async function readAdoptedImage(
  assets: NimiLocalAppClient['storage']['assets'],
  relativePath: string,
  fallbackMimeType: string | undefined,
  signal: AbortSignal,
) {
  const { asset, range, body } = await assets.read({ relativePath })
  const bytes = new Uint8Array(range.length)
  let offset = 0
  for await (const chunk of body) {
    signal.throwIfAborted()
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  if (offset !== range.length) throw new Error(t('生成图像读取失败。'))
  return blobDataUrl(new Blob([bytes], { type: asset.mediaType || fallbackMimeType?.trim() || 'image/png' }))
}
