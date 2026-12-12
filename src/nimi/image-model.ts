import { createElement } from 'react'

export const imageHead = {
  appId: 'io.github.nimiplatform.ai-pose-gallery-zh',
  slotId: 'main',
} as const

export function ImageModelPill() {
  return createElement('nimi-model-pill', { 'slot-id': imageHead.slotId })
}
