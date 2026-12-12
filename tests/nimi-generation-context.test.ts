import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createNimiLocalAppRuntimeScenarioJobClient } from '@nimiplatform/sdk/app'
import { runNimiRuntimeImageGeneration } from '@nimiplatform/sdk/features/generation'
import { imageHead, ImageModelPill } from '../src/nimi/image-model'
import assert from 'node:assert/strict'
import { submittedReferences, matchingDesktopResult } from '../src/lib/submittedReferences'
import { effectiveRecipePrompt } from '../src/lib/recipePrompt'
import type { GenerationHistoryItem, GenerationSnapshot, RecipeState } from '../src/types/gallery'

test('the model pill and SDK image job submit the same declared image slot', async () => {
  const markup = renderToStaticMarkup(createElement(ImageModelPill))
  assert.match(markup, /<nimi-model-pill slot-id="main">/)
  let selected: unknown
  const ai = createNimiLocalAppRuntimeScenarioJobClient({
    scenarioJobs: {
      async submit(_spec, options) {
        selected = options?.selection
        throw new Error('Stop at submission')
      },
    },
  } as Parameters<typeof createNimiLocalAppRuntimeScenarioJobClient>[0])
  await assert.rejects(runNimiRuntimeImageGeneration({
    head: imageHead,
    prompt: 'A wool coat',
    requestId: crypto.randomUUID(),
    idempotencyKey: crypto.randomUUID(),
    runtime: { ai },
  }), /Stop at submission/)
  assert.deepEqual(selected, { slotId: imageHead.slotId })
})

const base: RecipeState = { portrait: null, costume: null, pose: null }
const portrait = {
  id: 'sample-face',
  标题: '短发',
  发型名称: '短发',
  分区: '',
  发长: '短发',
  宽: 100,
  高: 100,
  字节数: 10,
  精选: false,
  热门: false,
  缩略图: 'thumbs/p.webp',
  原图: 'img/p.webp',
  检索: '',
}
const pose = {
  id: 'sample-stand',
  体系: '全身单人',
  姿势编号: 'P026',
  分类: '站姿',
  姿势名称: '单臂上举',
  角度: '正面',
  缩略图: 'thumbs/s.jpg',
  原图: 'img/s.png',
  检索: '',
}
const both: RecipeState = { ...base, portrait, pose }
function history(recipe: RecipeState, prompt: string, origin?: 'desktop' | 'web'): GenerationHistoryItem {
  return {
    id: 'job-1',
    createdAt: 0,
    provider: 'nimi',
    model: 'test',
    prompt,
    imageUrl: 'test.png',
    recipeSummary: '',
    origin,
    snapshot: { recipe, prompt } as GenerationSnapshot,
  }
}
test('Runtime references keep portrait, costume, pose and extra image order, including depth variants', () => {
  const refs = submittedReferences({
    ...both,
    pose: { ...pose, useDepth: true },
    extraImages: [{ id: 'blue', name: '蓝', url: 'data:image/png,blue' }],
  })
  assert.deepEqual(
    refs.map((r) => [r.role, r.url]),
    [
      ['portrait', 'img/p.webp'],
      ['pose', 'img/depth/s.webp'],
      ['extra', 'data:image/png,blue'],
    ],
  )
})
test('a desktop result matches its submitted prompt and references; Web, historical or different drafts stay in history', () => {
  const exact = history(both, '蓝衣', 'desktop')
  const records = [history(both, '蓝衣', 'web'), history(both, '蓝衣'), exact]
  assert.equal(matchingDesktopResult(records, both, '蓝衣'), exact)
  assert.equal(matchingDesktopResult(records, { ...both, portrait: null }, '蓝衣'), undefined)
  assert.equal(
    matchingDesktopResult(records, { ...both, pose: { ...pose, useDepth: true } }, '蓝衣'),
    undefined,
  )
  assert.equal(matchingDesktopResult(records, both, '绿衣'), undefined)
  for (const imageOptions of [{ aspectRatio: '3:4' }, { seed: 0 }, { negativePrompt: 'fog' }]) {
    const changed = { ...both, imageOptions }
    assert.equal(matchingDesktopResult(records, changed, '蓝衣'), undefined)
    const result = history(changed, '蓝衣', 'desktop')
    assert.equal(matchingDesktopResult([result], structuredClone(changed), '蓝衣'), result)
  }
  assert.equal(matchingDesktopResult([{ ...exact, snapshot: undefined }], both, '蓝衣'), undefined)
})
test('automatic wording follows the actual references; authored wording remains unchanged when a pose changes', () => {
  const one = effectiveRecipePrompt({ ...base, portrait }, 'realistic', null)
  const pair = effectiveRecipePrompt(both, 'realistic', null)
  assert.notEqual(one, pair)
  assert.match(pair, /单臂上举/)
  assert.equal(effectiveRecipePrompt(both, 'realistic', '蓝衣橙围巾'), '蓝衣橙围巾')
})

test('a text-only recipe starts empty and submits the user’s own description', () => {
  assert.equal(effectiveRecipePrompt(base, 'realistic', null), '')
  assert.equal(effectiveRecipePrompt(base, 'realistic', '提着蓝灯的渡船人'), '提着蓝灯的渡船人')
})
