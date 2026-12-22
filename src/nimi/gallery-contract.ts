import { outputRatios, type ImageOptions } from '../types/gallery'

export const workspaceId = 'pose-atlas.gallery.v1'
export const workspaceName = 'Pose Atlas · 桌面图库'
export const parts = ['pose', 'costume', 'portrait'] as const
export type Part = (typeof parts)[number]
export type Picked = { id: string; view?: string; depth?: boolean; uploaded?: boolean }
export type Selection = Partial<Record<Part, Picked>> & { extra?: Picked[]; imageOptions?: ImageOptions }
export type Card = { id: string; title: string; detail: string; views?: { id: string; label: string }[] }
export type ResultInfo = {
  id: string
  prompt: string
  model: string
  createdAt: number
  recipeSummary: string
}
export type StudioInfo = {
  selection: Selection
  prompt: string
  automatic: boolean
  busy: boolean
  error: string
  history: ResultInfo[]
}
export type PictureChunk = { data: string; size: number; type: string; offset: number }
export const chunkSize = 64 * 1024
export const uploadLimit = 24 * 1024 * 1024
const text = { type: 'string', minLength: 1, maxLength: 160 }
const offset = { type: 'integer', minimum: 0 }
const part = { type: 'string', enum: parts }
const pick = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: text, view: text, depth: { type: 'boolean' }, uploaded: { type: 'boolean' } },
}
const selection = {
  type: 'object',
  additionalProperties: false,
  properties: {
    pose: pick,
    costume: pick,
    portrait: pick,
    extra: { type: 'array', maxItems: 14, items: pick },
    imageOptions: {
      type: 'object',
      additionalProperties: false,
      properties: {
        aspectRatio: { type: 'string', enum: outputRatios },
        negativePrompt: { type: 'string', maxLength: 32768 },
        seed: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      },
    },
  },
}
const prompt = { type: 'string', maxLength: 32768 }
function op(
  name: string,
  displayName: string,
  effect: 'read' | 'write',
  properties: Record<string, unknown>,
  required: string[],
  description: string,
) {
  return {
    name,
    displayName,
    effect,
    description,
    inputSchemaJson: JSON.stringify({ type: 'object', properties, required, additionalProperties: false }),
    outputSchemaJson: '{"type":"object","additionalProperties":true}',
    supportsCancel: false as const,
    retryPolicy: 'none' as const,
  }
}
export const galleryOperations = [
  op(
    'catalog.list',
    '浏览图库',
    'read',
    { part, search: { type: 'string', maxLength: 200 }, offset, full: { type: 'boolean' } },
    ['part', 'offset'],
    'Search one page of poses, garments or portraits from this PC.',
  ),
  op(
    'picture.read',
    '查看参考图',
    'read',
    { part, item: pick, variant: { type: 'string', enum: ['thumb', 'original'] }, offset },
    ['part', 'item', 'variant', 'offset'],
    'Read the indexed image for a gallery item or an owned upload.',
  ),
  op(
    'studio.read',
    '查看合成台与历史',
    'read',
    {},
    [],
    'Read this desktop workspace’s current recipe, generation progress and result list.',
  ),
  op(
    'recipe.describe',
    '预览配方提示词',
    'read',
    { selection },
    ['selection'],
    'Build the prompt for the exact selected PC references in their model input order.',
  ),
  op(
    'recipe.save',
    '保存到电脑',
    'write',
    { selection, prompt },
    ['selection', 'prompt'],
    'Save the selected recipe and prompt to the current desktop workspace.',
  ),
  op(
    'upload.append',
    '传入参考图片',
    'write',
    {
      id: text,
      name: text,
      media: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp'] },
      offset,
      total: { type: 'integer', minimum: 1, maximum: uploadLimit },
      data: { type: 'string', minLength: 4, maxLength: 87384 },
    },
    ['id', 'name', 'media', 'offset', 'total', 'data'],
    'Transfer a selected reference image in ordered chunks; uploads belong to the calling connection.',
  ),
  op(
    'studio.stitch',
    '制作参考拼图',
    'read',
    { selection },
    ['selection'],
    'Compose the selected reference sheet on the PC.',
  ),
  op(
    'studio.generate',
    '生成并保存角色图',
    'write',
    { selection, prompt },
    ['selection', 'prompt'],
    'Start one image generation with the PC App model and save it to the existing gallery history.',
  ),
  op(
    'result.read',
    '获取图片结果',
    'read',
    { id: text, offset },
    ['id', 'offset'],
    'Read a saved history image or the caller’s temporary reference sheet.',
  ),
]

export type UploadPart = {
  id: string
  name: string
  media: string
  total: number
  offset: number
  data: string
}
type GalleryInputs = {
  'catalog.list': { part: Part; search?: string; offset: number; full?: boolean }
  'picture.read': { part: Part; item: Picked; variant: 'original' | 'thumb'; offset: number }
  'studio.read': Record<string, never>
  'recipe.describe': { selection: Selection }
  'recipe.save': { selection: Selection; prompt: string }
  'studio.generate': { selection: Selection; prompt: string }
  'upload.append': UploadPart
  'studio.stitch': { selection: Selection }
  'result.read': { id: string; offset: number }
}
export type GalleryRequest = {
  [K in keyof GalleryInputs]: { operation: K; input: GalleryInputs[K] }
}[keyof GalleryInputs]
