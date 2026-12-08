import { ANGLES, isNsfwCostume, isNsfwPose } from '@/api/gallery'
import { selectCostumeView } from '@/lib/costumeSources'
import { poseImagePath, poseThumbPath } from '@/lib/recipeImages'
import type { CostumeItem, PortraitItem, PoseItem } from '@/types/gallery'
import type { Card, Part, Picked } from './gallery-contract'

export type GalleryEntry = PoseItem | CostumeItem | PortraitItem
const catalogs: Record<Part, string[]> = {
  pose: ['pose-zh'],
  costume: ['costume-zh', 'costume-anime-zh', 'costume-gia-anime-zh', 'costume-shisei-zh'],
  portrait: ['portrait-zh'],
}
const loaded = new Map<Part, Promise<Map<string, GalleryEntry>>>()
export function galleryIndex(part: Part) {
  let pending = loaded.get(part)
  if (!pending) {
    pending = Promise.all(
      catalogs[part].map(async (name) => {
        const res = await fetch('/data/' + name + '.json')
        if (!res.ok) throw new Error('无法读取本机图库 ' + name)
        return (await res.json()) as GalleryEntry[]
      }),
    ).then((lists) => new Map(lists.flat().map((item) => [item.id, item])))
    loaded.set(part, pending)
    void pending.catch(() => loaded.delete(part))
  }
  return pending
}
export function galleryCard(row: GalleryEntry): Card {
  if ('姿势名称' in row)
    return {
      id: row.id,
      title: row.姿势名称,
      detail: [row.角度, row.体系, row.分类].filter(Boolean).join(' · '),
    }
  if ('服装名称' in row)
    return {
      id: row.id,
      title: row.服装名称,
      detail: [row.分类, row.来源].filter(Boolean).join(' · '),
      views: row.views?.map(({ id, label }) => ({ id, label })),
    }
  return {
    id: row.id,
    title: row.标题,
    detail: [row.发型名称, row.发长, row.分区].filter(Boolean).join(' · '),
  }
}
export async function listCards(part: Part, search: string, offset: number, full: boolean) {
  const rows = Array.from((await galleryIndex(part)).values()).filter((row) => {
    if (!full && (('姿势名称' in row && isNsfwPose(row)) || ('服装名称' in row && isNsfwCostume(row))))
      return false
    return (
      !search ||
      (row.id + ' ' + row.检索 + ' ' + galleryCard(row).detail)
        .toLowerCase()
        .includes(search.trim().toLowerCase())
    )
  })
  if (part === 'pose' && !search)
    rows.sort(
      (a, b) =>
        ANGLES.indexOf((a as PoseItem).角度 as (typeof ANGLES)[number]) -
        ANGLES.indexOf((b as PoseItem).角度 as (typeof ANGLES)[number]),
    )
  return { total: rows.length, items: rows.slice(offset, offset + 12).map(galleryCard) }
}
export async function resolveEntry(part: Part, value: Picked) {
  const row = (await galleryIndex(part)).get(value.id)
  if (!row) throw new Error('图库条目不存在：' + value.id)
  if ('服装名称' in row) return selectCostumeView(row, value.view)
  if ('姿势名称' in row) return { ...row, useDepth: value.depth === true }
  return row
}
export function imagePath(row: GalleryEntry, original: boolean) {
  if ('姿势名称' in row) return original ? poseImagePath(row) : poseThumbPath(row)
  return original ? row.原图 : row.缩略图
}
