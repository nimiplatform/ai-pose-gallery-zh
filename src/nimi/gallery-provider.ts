import type { NimiLocalAppClient } from '@nimiplatform/sdk'
import { blobDataUrl } from '@/lib/persistentImages'
import { referenceImageUrl, uploadedReferences } from '@/lib/recipeImages'
import { stitchRecipeCanvas } from '@/services/aiGenerator'
import type { CostumeItem, PortraitItem, PoseItem, RecipeState, GenerationHistoryItem } from '@/types/gallery'
import { getDesktopRuntimeScope, isNimiManaged, subscribeNimiDesktopShell } from './runtime'
import { imagePath, listCards, resolveEntry, type GalleryEntry } from './desktop-catalog'
import {
  galleryOperations,
  workspaceId,
  workspaceName,
  chunkSize,
  uploadLimit,
  parts,
  type Part,
  type Picked,
  type Selection,
  type StudioInfo,
  type GalleryRequest,
  type UploadPart,
} from './gallery-contract'

export interface DesktopStudio {
  recipe: RecipeState
  prompt: string
  automatic: boolean
  describe(recipe: RecipeState): string
  history: GenerationHistoryItem[]
  busy: boolean
  error: string
  save(recipe: RecipeState, prompt: string | null): Promise<void>
  generate(recipe: RecipeState, prompt: string): Promise<string>
}
let studio: DesktopStudio | null = null
export function bindDesktopStudio(value: DesktopStudio | null) {
  studio = value
}
function current() {
  if (!studio) throw new Error('电脑图库正在打开，请稍后再试')
  return studio
}
function currentSelection(recipe: RecipeState): Selection {
  const result: Selection = { imageOptions: recipe.imageOptions }
  for (const part of parts) {
    const row = recipe[part]
    if (row)
      result[part] = {
        id: row.id,
        uploaded: row.source === 'upload',
        ...('selectedView' in row ? { view: row.selectedView } : {}),
        ...('useDepth' in row ? { depth: row.useDepth } : {}),
      }
  }
  result.extra = recipe.extraImages?.map((x) => ({ id: x.id, uploaded: true }))
  return result
}
interface Uploaded {
  name: string
  type: string
  total: number
  offset: number
  bytes: Uint8Array<ArrayBuffer>
  url?: string
  seen: number
}
class GalleryWorkspace {
  uploads = new Map<string, Uploaded>()
  sheets = new Map<string, { owner: string; sheet: Blob; created: number }>()
  images = new Map<string, Promise<Blob>>()
  private readonly signal: AbortSignal
  constructor(signal: AbortSignal) {
    this.signal = signal
  }
  private userImage(owner: string, id: string) {
    const record = this.uploads.get(owner + '|' + id)
    if (record?.url) {
      record.seen = Date.now()
      return { id, name: record.name, url: record.url }
    }
    const recipe = current().recipe
    const saved = recipe.extraImages?.find((x) => x.id === id)
    if (saved) return saved
    for (const part of parts) {
      const row = recipe[part]
      if (row?.source === 'upload' && row.id === id) return { id, name: row.检索, url: row.原图 }
    }
    throw new Error('找不到已上传的参考图，请重新选择本地文件')
  }
  private async entry(owner: string, part: Part, pick: Picked): Promise<GalleryEntry> {
    if (!pick.uploaded) return resolveEntry(part, pick)
    const source = this.userImage(owner, pick.id)
    const previous = current().recipe[part]
    if (previous?.source === 'upload' && previous.id === pick.id) return previous
    const row = uploadedReferences(source.name, source.url, 0, 0, 0)[part]
    return { ...row, id: source.id }
  }
  private async recipe(owner: string, s: Selection): Promise<RecipeState> {
    const total = parts.filter((p) => s[p]).length + (s.extra?.length || 0)
    if (total > 14) throw new Error('每次最多可选择 14 张参考图')
    const [pose, costume, portrait] = await Promise.all(
      parts.map((p) => (s[p] ? this.entry(owner, p, s[p]!) : null)),
    )
    return {
      pose: pose as PoseItem | null,
      costume: costume as CostumeItem | null,
      portrait: portrait as PortraitItem | null,
      imageOptions: s.imageOptions,
      extraImages: (s.extra || []).map((p) => this.userImage(owner, p.id)),
    }
  }
  private async read(blob: Blob, offset: number) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= blob.size)
      throw new Error('图片片段超出范围')
    const dataUrl = await blobDataUrl(blob.slice(offset, offset + chunkSize))
    return { size: blob.size, type: blob.type, data: dataUrl.slice(dataUrl.indexOf(',') + 1), offset }
  }
  private async cached(url: string) {
    let request = this.images.get(url)
    if (!request) {
      request = fetch(referenceImageUrl(url), {
        signal: this.signal,
        credentials: 'omit',
        redirect: 'error',
      }).then(async (res) => {
        if (!res.ok) throw new Error('图片读取失败（' + res.status + '）')
        const blob = await res.blob()
        if (!/^image\/(?:png|jpeg|webp|gif)$/.test(blob.type)) throw new Error('图库文件格式无效')
        return blob
      })
      if (this.images.size >= 36) this.images.delete(this.images.keys().next().value!)
      this.images.set(url, request)
      void request.catch(() => this.images.delete(url))
    }
    return await request
  }
  // Runtime validates each JSON object against the advertised operation schema before dispatch.
  async dispatch(owner: string, { operation: name, input: p }: GalleryRequest) {
    if (!owner) throw new Error('缺少已验证的调用方')
    this.signal.throwIfAborted()
    switch (name) {
      case 'catalog.list':
        return listCards(p.part, p.search || '', p.offset, p.full === true)
      case 'picture.read': {
        const row = await this.entry(owner, p.part, p.item)
        return this.read(await this.cached(imagePath(row, p.variant === 'original')), p.offset)
      }
      case 'recipe.describe':
        return { prompt: current().describe(await this.recipe(owner, p.selection)) }
      case 'studio.read': {
        const s = current()
        return {
          selection: currentSelection(s.recipe),
          prompt: s.prompt,
          automatic: s.automatic,
          busy: s.busy,
          error: s.error,
          history: s.history.map(({ id, prompt, model, createdAt, recipeSummary }) => ({
            id,
            prompt: prompt.slice(0, 1024),
            model,
            createdAt,
            recipeSummary,
          })),
        } satisfies StudioInfo
      }
      case 'recipe.save':
      case 'studio.generate': {
        const recipe = await this.recipe(owner, p.selection)
        const s = current()
        if (s.busy) throw new Error('请等电脑完成当前任务')
        const custom = p.prompt.trim() ? p.prompt : null
        this.signal.throwIfAborted()
        if (name === 'studio.generate')
          return { id: 'nimi:' + (await s.generate(recipe, custom ?? s.describe(recipe))) }
        await s.save(recipe, custom)
        return { saved: true }
      }
      case 'studio.stitch': {
        const source = await stitchRecipeCanvas(await this.recipe(owner, p.selection))
        this.signal.throwIfAborted()
        const now = Date.now()
        for (const [key, value] of this.sheets) if (now - value.created > 600000) this.sheets.delete(key)
        if (this.sheets.size >= 32) this.sheets.delete(this.sheets.keys().next().value!)
        const id = 'sheet:' + crypto.randomUUID()
        this.sheets.set(id, { owner, sheet: await (await fetch(source)).blob(), created: now })
        return { id }
      }
      case 'result.read': {
        if (p.id.startsWith('sheet:')) {
          const sheet = this.sheets.get(p.id)
          if (!sheet || sheet.owner !== owner || Date.now() - sheet.created > 600000)
            throw new Error('请重新制作参考拼图')
          return this.read(sheet.sheet, p.offset)
        }
        const result = current().history.find((r) => r.id === p.id)
        if (!result) throw new Error('电脑上没有这条生成记录')
        return this.read(await this.cached(result.imageUrl), p.offset)
      }
      case 'upload.append':
        return this.append(owner, p)
      default:
        throw new Error('未知图库操作')
    }
  }
  private async append(owner: string, p: UploadPart) {
    const key = owner + '|' + p.id,
      now = Date.now()
    for (const [k, v] of this.uploads) if (now - v.seen > 15 * 60_000) this.uploads.delete(k)
    let item = this.uploads.get(key)
    if (!item) {
      if (
        p.offset !== 0 ||
        p.total > uploadLimit ||
        p.total < 1 ||
        this.uploads.size >= 64 ||
        Array.from(this.uploads.values()).reduce((n, x) => n + x.total, 0) + p.total > 128 * 1024 ** 2
      )
        throw new Error('上传无效或空间已满')
      item = {
        name: p.name,
        type: p.media,
        total: p.total,
        offset: 0,
        seen: now,
        bytes: new Uint8Array(p.total),
      }
      this.uploads.set(key, item)
    }
    const bytes = Uint8Array.from(atob(p.data), (c) => c.charCodeAt(0))
    if (
      item.type !== p.media ||
      item.total !== p.total ||
      item.name !== p.name ||
      p.offset !== item.offset ||
      !bytes.length ||
      bytes.length > chunkSize ||
      item.offset + bytes.length > item.total
    )
      throw new Error('图片上传片段不连续')
    item.bytes.set(bytes, item.offset)
    item.offset += bytes.length
    item.seen = now
    if (item.offset === item.total) {
      const blob = new Blob([item.bytes], { type: item.type })
      try {
        const image = await createImageBitmap(blob)
        image.close()
        item.url = await blobDataUrl(blob)
      } catch {
        this.uploads.delete(key)
        throw new Error('无法解码上传的图片')
      }
    }
    return { offset: item.offset }
  }
}
async function provide(client: NimiLocalAppClient, signal: AbortSignal) {
  const provider = new GalleryWorkspace(signal)
  const integration = client.integration
  await integration.registerProvider({
    integrationId: workspaceId,
    displayName: workspaceName,
    skill:
      'Browse this computer’s installed reference gallery. Select indexed poses, costumes and portraits or upload images, save the recipe and generate with the desktop App model. Generation writes the original desktop gallery history and may incur model costs.',
    operations: galleryOperations,
  })
  while (!signal.aborted) {
    const poll = await integration.pollProvider({ waitMs: 20000 })
    for (const call of poll.calls) {
      signal.throwIfAborted()
      let errorCode = '',
        result: unknown
      try {
        result = await provider.dispatch(call.consumerRef, {
          operation: call.operation,
          input: JSON.parse(call.inputJson),
        } as GalleryRequest)
      } catch (e) {
        errorCode = 'POSE_ATLAS_OPERATION_FAILED'
        result = { error: e instanceof Error ? e.message : String(e) }
      }
      signal.throwIfAborted()
      await integration.completeProvider({
        callId: call.callId,
        errorCode,
        resultJson: JSON.stringify(result),
      })
    }
  }
}
export function startGalleryProvider() {
  if (!isNimiManaged) return
  let last: AbortSignal | undefined
  function observe() {
    const scope = getDesktopRuntimeScope()
    if (!scope || scope.signal === last) return
    const { client, signal } = scope
    last = signal
    void provide(client, signal).catch((error) => {
      if (!signal.aborted) console.error('桌面图库服务连接失败', error)
    })
  }
  subscribeNimiDesktopShell(observe)
  observe()
}
