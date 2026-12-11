import { poseImagePath } from './recipeImages'
import type { GenerationHistoryItem, RecipeState } from '../types/gallery'

/** The order used by both the generated prompt and the Runtime image request. */
export function submittedReferences(recipe: RecipeState) {
  const images: { role: string; id: string; url: string; label: string }[] = []
  if (recipe.portrait)
    images.push({
      role: 'portrait',
      id: recipe.portrait.id,
      url: recipe.portrait.原图,
      label: recipe.portrait.标题,
    })
  if (recipe.costume)
    images.push({
      role: 'costume',
      id: recipe.costume.id,
      url: recipe.costume.原图,
      label: recipe.costume.服装名称,
    })
  if (recipe.pose)
    images.push({
      role: 'pose',
      id: recipe.pose.id,
      url: poseImagePath(recipe.pose),
      label: recipe.pose.姿势名称 + ' · ' + recipe.pose.角度,
    })
  for (const extra of recipe.extraImages || [])
    images.push({ role: 'extra', id: extra.id, url: extra.url, label: extra.name })
  return images
}
export function matchingDesktopResult(history: GenerationHistoryItem[], recipe: RecipeState, prompt: string) {
  return history.find(
    (record) =>
      record.origin === 'desktop' &&
      record.prompt === prompt &&
      record.snapshot &&
      sameComposition(record.snapshot.recipe, recipe),
  )
}
export function sameComposition(left: RecipeState, right: RecipeState) {
  const first = submittedReferences(left),
    second = submittedReferences(right)
  return (
    left.imageOptions?.aspectRatio === right.imageOptions?.aspectRatio &&
    left.imageOptions?.negativePrompt === right.imageOptions?.negativePrompt &&
    left.imageOptions?.seed === right.imageOptions?.seed &&
    first.length === second.length &&
    first.every((r, i) => r.role === second[i].role && r.id === second[i].id && r.url === second[i].url)
  )
}
