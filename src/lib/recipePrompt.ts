import { buildRecipePrompt } from '../services/aiGenerator'
import type { RecipeState } from '../types/gallery'

export function effectiveRecipePrompt(recipe: RecipeState, style: string, custom: string | null) {
  return custom ?? buildRecipePrompt(recipe, style)
}
