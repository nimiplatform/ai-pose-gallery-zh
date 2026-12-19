import type {
  NimiAIConfigEffectiveSelection,
  NimiImageCapabilityProfile,
} from '@nimiplatform/sdk/ai'
import type { ImageOptions } from '../types/gallery'

export type NimiImageRequestOptions = {
  aspectRatio?: string
  size?: string
  negativePrompt?: string
  seed?: number
}

const ALIGNED_LONG_SIDE = 1024
const DIMENSION_ALIGNMENT = 64
const MAX_DIMENSION = 4096

function parseRatioPair(value: string, separator: ':' | 'x'): [number, number] | undefined {
  const match =
    separator === ':'
      ? /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(value)
      : /^\s*(\d+)\s*[xX]\s*(\d+)\s*$/.exec(value)
  if (!match) return undefined
  const width = Number(match[1])
  const height = Number(match[2])
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined
  }
  return [width, height]
}

function clampAlignedDimension(value: number): number {
  const rounded = Math.round(value / DIMENSION_ALIGNMENT) * DIMENSION_ALIGNMENT
  return Math.min(MAX_DIMENSION, Math.max(DIMENSION_ALIGNMENT, rounded))
}

export function aspectRatioToAlignedSize(aspectRatio: string): string | undefined {
  const pair = parseRatioPair(aspectRatio, ':')
  if (!pair) return undefined
  const [rw, rh] = pair
  if (rw >= rh) {
    return `${ALIGNED_LONG_SIDE}x${clampAlignedDimension((ALIGNED_LONG_SIDE * rh) / rw)}`
  }
  return `${clampAlignedDimension((ALIGNED_LONG_SIDE * rw) / rh)}x${ALIGNED_LONG_SIDE}`
}

function closestByRatio(
  targetRatio: number,
  candidates: readonly string[],
  separator: ':' | 'x',
): string | undefined {
  let best: string | undefined
  let bestDiff = Number.POSITIVE_INFINITY
  for (const candidate of candidates) {
    const pair = parseRatioPair(candidate, separator)
    if (!pair) continue
    const diff = Math.abs(Math.log(pair[0] / pair[1] / targetRatio))
    if (diff < bestDiff) {
      bestDiff = diff
      best = candidate
    }
  }
  return best
}

function getImageCapabilityProfile(
  selection: NimiAIConfigEffectiveSelection | undefined,
): NimiImageCapabilityProfile | undefined {
  const profile =
    selection?.capabilityProfile ??
    (selection?.resource?.oneofKind === 'local'
      ? selection.resource.local.capabilityProfile
      : selection?.resource?.oneofKind === 'cloud'
        ? selection.resource.cloud.target.capabilityProfile
        : selection?.resource?.oneofKind === 'external'
          ? selection.resource.external.target.capabilityProfile
          : undefined)
  return profile?.detail?.oneofKind === 'image' ? profile.detail.image : undefined
}

function isLocalImageRoute(
  selection: NimiAIConfigEffectiveSelection | undefined,
  imageProfile: NimiImageCapabilityProfile | undefined,
): boolean {
  const kind = selection?.resource?.oneofKind
  if (kind === 'local' || kind === 'external') return true
  if (kind === 'cloud') return false
  if (!imageProfile) return false
  return (
    imageProfile.supportedAspectRatios.length === 0 &&
    imageProfile.supportedOutputFormats.length === 1 &&
    imageProfile.supportedOutputFormats[0]?.trim().toLowerCase() === 'png'
  )
}

export function resolveNimiImageOptions(
  options: ImageOptions | undefined,
  selection?: NimiAIConfigEffectiveSelection,
): NimiImageRequestOptions {
  if (!options) return {}

  const imageProfile = getImageCapabilityProfile(selection)
  const resolved: NimiImageRequestOptions = {}

  const requestedAspectRatio = options.aspectRatio?.trim() || ''
  if (requestedAspectRatio) {
    const parsedRatio = parseRatioPair(requestedAspectRatio, ':')
    if (imageProfile) {
      if (imageProfile.supportedAspectRatios.includes(requestedAspectRatio)) {
        resolved.aspectRatio = requestedAspectRatio
      } else {
        const matchedSize = parsedRatio
          ? closestByRatio(parsedRatio[0] / parsedRatio[1], imageProfile.supportedSizes, 'x')
          : undefined
        if (matchedSize) {
          resolved.size = matchedSize
        } else if (imageProfile.supportedSizes.length === 0) {
          const aligned = aspectRatioToAlignedSize(requestedAspectRatio)
          if (aligned) resolved.size = aligned
        } else if (parsedRatio && imageProfile.supportedAspectRatios.length > 0) {
          const closestRatio = closestByRatio(
            parsedRatio[0] / parsedRatio[1],
            imageProfile.supportedAspectRatios,
            ':',
          )
          if (closestRatio) resolved.aspectRatio = closestRatio
        }
      }
    } else if (isLocalImageRoute(selection, undefined)) {
      const aligned = aspectRatioToAlignedSize(requestedAspectRatio)
      if (aligned) resolved.size = aligned
    } else {
      resolved.aspectRatio = requestedAspectRatio
    }
  }

  const negativePrompt = options.negativePrompt?.trim() || ''
  if (negativePrompt && imageProfile?.supportsNegativePrompt !== false) {
    resolved.negativePrompt = negativePrompt
  }

  if (
    options.seed !== undefined &&
    Number.isFinite(options.seed) &&
    imageProfile?.supportsSeed !== false
  ) {
    resolved.seed = options.seed
  }

  return resolved
}
