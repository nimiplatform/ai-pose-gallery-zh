import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { NimiAIConfigEffectiveSelection } from '@nimiplatform/sdk/ai'
import { createNimiLocalAppRuntimeScenarioJobClient } from '@nimiplatform/sdk/app'
import { runNimiRuntimeImageGeneration } from '@nimiplatform/sdk/features/generation'
import { imageHead, ImageModelPill } from '../src/nimi/image-model'
import { resolveNimiImageOptions } from '../src/nimi/image-options'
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

const localSdSelection: NimiAIConfigEffectiveSelection = {
  capabilityContract: 'image.generate',
  state: 'ready',
  reasons: [],
  resource: {
    oneofKind: 'local',
    local: {
      loadoutRef: 'local-sd-qwen-image-21-q4',
      label: 'Qwen Image 21 Local · Q4',
      capabilityContract: 'image.generate',
      implementation: {
        implementationId: 'sd.cpp',
        driverId: 'stable-diffusion',
        driverDialect: 'sd.cpp',
      },
      implementationSupportedFeatures: [],
      configuredFeatures: [],
      state: 'ready',
      reasons: [],
    },
  },
  capabilityProfile: {
    wireDialect: 'stable-diffusion',
    inputRoles: [],
    silentIgnoreFields: [],
    detail: {
      oneofKind: 'image',
      image: {
        supportedBackgrounds: [],
        supportedControlTypes: [],
        supportedOutputFormats: ['png'],
        supportedSizes: [],
        supportedAspectRatios: [],
        supportsNegativePrompt: true,
        supportsSeed: true,
        supportsStrength: true,
        supportedScales: [],
      },
    },
  },
}

const geminiCloudSelection: NimiAIConfigEffectiveSelection = {
  capabilityContract: 'image.generate',
  state: 'ready',
  reasons: [],
  resource: {
    oneofKind: 'cloud',
    cloud: {
      connector: {
        connectorRef: 'connector-gemini',
        label: 'Gemini',
        provider: 'gemini',
        state: 'ready',
        reasons: [],
      },
      target: {
        connectorRef: 'connector-gemini',
        label: 'gemini-nano-banana-3',
        capabilityContract: 'image.generate',
        target: {
          provider: 'gemini',
          modelId: 'gemini-nano-banana-3',
          wireDialect: 'gemini.images',
          targetSource: 'catalog',
        },
        supportedFeatures: [],
        state: 'ready',
        reasons: [],
      },
    },
  },
  capabilityProfile: {
    wireDialect: 'gemini.images',
    inputRoles: [],
    silentIgnoreFields: [],
    detail: {
      oneofKind: 'image',
      image: {
        supportedBackgrounds: ['auto', 'transparent', 'opaque'],
        supportedControlTypes: [],
        supportedOutputFormats: ['png', 'jpeg', 'svg'],
        supportedSizes: ['1K', '2K', '4K', '8K'],
        supportedAspectRatios: ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9'],
        supportsNegativePrompt: false,
        supportsSeed: true,
        supportsStrength: false,
        supportedScales: [],
      },
    },
  },
}

async function captureSubmittedImageSpec(
  options: RecipeState['imageOptions'],
  selection?: NimiAIConfigEffectiveSelection,
) {
  let submittedSpec: Record<string, unknown> | undefined
  const ai = createNimiLocalAppRuntimeScenarioJobClient({
    scenarioJobs: {
      async submit(spec) {
        submittedSpec = spec as unknown as Record<string, unknown>
        throw new Error('Stop at submission')
      },
    },
  } as Parameters<typeof createNimiLocalAppRuntimeScenarioJobClient>[0])
  await assert.rejects(
    runNimiRuntimeImageGeneration({
      head: imageHead,
      prompt: 'A wool coat',
      ...resolveNimiImageOptions(options, selection),
      requestId: crypto.randomUUID(),
      idempotencyKey: crypto.randomUUID(),
      runtime: { ai },
    }),
    /Stop at submission/,
  )
  return submittedSpec
}

test('default image generation omits aspectRatio, size, quality, style, outputFormat and negativePrompt', async () => {
  for (const selection of [undefined, localSdSelection, geminiCloudSelection]) {
    const spec = await captureSubmittedImageSpec(undefined, selection)
    assert.equal(spec?.aspectRatio, '')
    assert.equal(spec?.size, '')
    assert.equal(spec?.quality, '')
    assert.equal(spec?.style, '')
    assert.equal(spec?.outputFormat, undefined)
    assert.equal(spec?.negativePrompt, '')
    assert.equal(spec?.seed, undefined)
  }
})

test('Local SD profile translates explicit aspectRatio to 64-aligned size while omitting aspectRatio, quality and style', async () => {
  const cases: Array<[string, string]> = [
    ['1:1', '1024x1024'],
    ['3:4', '768x1024'],
    ['4:3', '1024x768'],
    ['16:9', '1024x576'],
    ['9:16', '576x1024'],
    ['16:10', '1024x640'],
  ]
  for (const [aspectRatio, expectedSize] of cases) {
    const spec = await captureSubmittedImageSpec(
      { aspectRatio, negativePrompt: 'blurry', seed: 42 },
      localSdSelection,
    )
    assert.equal(spec?.aspectRatio, '')
    assert.equal(spec?.size, expectedSize)
    assert.equal(spec?.quality, '')
    assert.equal(spec?.style, '')
    assert.equal(spec?.outputFormat, undefined)
    assert.equal(spec?.negativePrompt, 'blurry')
    assert.equal(spec?.seed, 42)
  }

  // Profile-only Local SD detection (without resource metadata) also translates aspectRatio to size.
  const profileOnlyLocal: NimiAIConfigEffectiveSelection = {
    ...localSdSelection,
    resource: null,
  }
  const profileOnlySpec = await captureSubmittedImageSpec(
    { aspectRatio: '3:4', seed: 0 },
    profileOnlyLocal,
  )
  assert.equal(profileOnlySpec?.aspectRatio, '')
  assert.equal(profileOnlySpec?.size, '768x1024')
  assert.equal(profileOnlySpec?.seed, 0)

  // Enumerated WxH sizes pick the closest matching dimension and respect supportsSeed: false.
  const enumeratedCloudSelection: NimiAIConfigEffectiveSelection = {
    ...geminiCloudSelection,
    capabilityProfile: {
      wireDialect: 'openai.images',
      inputRoles: [],
      silentIgnoreFields: [],
      detail: {
        oneofKind: 'image',
        image: {
          supportedBackgrounds: [],
          supportedControlTypes: [],
          supportedOutputFormats: ['png', 'jpeg', 'webp'],
          supportedSizes: ['1024x1024', '1024x1536', '1536x1024'],
          supportedAspectRatios: [],
          supportsNegativePrompt: false,
          supportsSeed: false,
          supportsStrength: false,
          supportedScales: [],
        },
      },
    },
  }
  const enumeratedSpec = await captureSubmittedImageSpec(
    { aspectRatio: '3:4', negativePrompt: 'fog', seed: 0 },
    enumeratedCloudSelection,
  )
  assert.equal(enumeratedSpec?.aspectRatio, '')
  assert.equal(enumeratedSpec?.size, '1024x1536')
  assert.equal(enumeratedSpec?.negativePrompt, '')
  assert.equal(enumeratedSpec?.seed, undefined)
})

test('Cloud Connector profile preserves supported aspectRatio and omits negativePrompt when unsupported', async () => {
  const spec = await captureSubmittedImageSpec(
    { aspectRatio: '3:4', negativePrompt: 'blurry', seed: 7 },
    geminiCloudSelection,
  )
  assert.equal(spec?.aspectRatio, '3:4')
  assert.equal(spec?.size, '')
  assert.equal(spec?.negativePrompt, '')
  assert.equal(spec?.seed, 7)
  assert.equal(spec?.quality, '')
  assert.equal(spec?.style, '')
})
