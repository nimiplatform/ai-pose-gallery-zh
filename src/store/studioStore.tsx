import { effectiveRecipePrompt } from '@/lib/recipePrompt'
import { bindDesktopStudio } from '@/nimi/gallery-provider'
import { getNimiRuntimeScenarioJobTerminalStatusFromError } from '@nimiplatform/sdk/runtime'
import {
  generateNimiCharacterImage,
  isNimiConnectionRequiredResult,
  isNimiManaged,
  requireDesktopImageRuntime,
  resumeNimiCharacterImage,
  useNimiDesktopScope,
  useNimiRuntimeReady,
} from '@/nimi/runtime'
import {
  loadNimiStudioState,
  removeUnreferencedNimiAssets,
  saveNimiStudioActiveTask,
  saveNimiStudioHistory,
  saveNimiStudioPreferences,
  saveNimiStudioPrompt,
  saveNimiStudioRecipe,
  type NimiStudioStorageScope,
} from '@/nimi/studio-storage'
import { PIXAI_MODEL, PixAiRejectedError, PixAiTerminalError, resumePixAiTask, } from '@/services/pixai'
import { DEFAULT_API_CONFIG, mergeStoredConfig, shouldEnableProxyByDefault } from './studioConfig'
import { migrateActiveTask, taskHistoryId, type ActiveTask } from '@/lib/generationTask'
import { createContext, type ReactNode, useContext, useEffect, useEffectEvent, useRef, useState } from 'react'
import { toast } from '@/lib/notifications'
import { isNsfwCostume, isNsfwPose } from '@/api/gallery'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useComfyConnection, type ComfyConnectionState } from './useComfyConnection'
import { idbRead, idbWrite } from '@/lib/idbStorage'
import { parseParameterWorkflow, workflowIdentity } from '@/lib/comfyWorkflowParameters'
import { durableImage, snapshotGeneration } from '@/lib/generationSnapshot'
import { recipeBackup } from '@/lib/recipeImages'
import { randomSlot, type RandomScope, type ReferencePools, type ReferenceSlot } from '@/lib/randomRecipe'
import {
  buildRecipePrompt,
  generateCharacterImage,
  resumeComfyTask,
  ComfyTaskError,
  ComfySubmissionRejectedError,
  type GenerationProgress,
  PROVIDER_META,
} from '@/services/aiGenerator'
import type {
  ApiConfig,
  ComfyUiParams,
  CostumeItem,
  DoubaoParams,
  ExtraReferenceImage,
  GeminiParams,
  GenerationHistoryItem,
  GptParams,
  ImageProviderId,
  PortraitItem,
  PoseItem,
  PixAiParams,
  ProviderEndpointConfig,
  QwenParams,
  RecipeState,
} from '@/types/gallery'
import { costumeName, portraitStyle, poseName, t, term, tn } from '@/i18n'

const CFG_KEY = 'pose_atlas_api_config_v3'
const RECIPE_KEY = 'pose_atlas_recipe_v3'
const HISTORY_KEY = 'pose_atlas_history_v3'
const TASK_KEY = 'pose_atlas_active_task_v1'
const SAFE_MODE_KEY = 'pose_atlas_safe_mode_v1'
const EMPTY_RECIPE: RecipeState = { portrait: null, costume: null, pose: null, extraImages: [] }

interface StudioContextValue {
  comfyConnection: ComfyConnectionState
  checkComfyConnection: (manual?: boolean) => Promise<void>
  setComfyConnectionVisible: (visible: boolean) => void
  hydrated: boolean
  activeTask: ActiveTask | null
  resumeGeneration: () => Promise<void>
  stopTracking: () => Promise<void>
  abandonTask: () => Promise<void>
  recoverPixAiTask: (taskId: string) => Promise<void>
  recipe: RecipeState
  apiConfig: ApiConfig
  history: GenerationHistoryItem[]
  safeMode: boolean
  toggleSafeMode: () => void
  requestUnlockNsfw: (onUnlocked?: () => void) => void
  poseDepthMode: boolean
  setPoseDepthMode: (val: boolean) => void
  toggleRecipePoseDepth: () => void
  // 全局持久化的合成台状态（切换页面不丢失、不断开请求）
  customPrompt: string | null
  setCustomPrompt: (val: string | null) => void
  generationOrigin: GenerationHistoryItem['origin']
  attemptedDraft: {recipe:RecipeState;prompt:string}|null
  isGenerating: boolean
  generatingModel: string
  generationProgress: GenerationProgress | null
  generationError: string
  startGeneration: (overridePrompt?: string) => Promise<void>
  setImageOptions: (options: RecipeState['imageOptions']) => void
  setPortrait: (item: PortraitItem | null) => void
  setCostume: (item: CostumeItem | null) => void
  setPose: (item: PoseItem | null) => void
  togglePortrait: (item: PortraitItem) => void
  toggleCostume: (item: CostumeItem) => void
  togglePose: (item: PoseItem) => void
  addExtraImage: (item: { name: string; url: string }) => void
  removeExtraImage: (id: string) => void
  updateExtraImageName: (id: string, name: string) => void
  setWorkflowImage: (nodeId: string, image: ExtraReferenceImage | null, identity: string) => void
  clearRecipe: () => void
  randomizeRecipe: (pools: { portraits?: PortraitItem[]; costumes?: CostumeItem[]; poses?: PoseItem[] }) => void
  randomizeSlot: (slot: ReferenceSlot, scope: RandomScope, pools: ReferencePools, expectedId?: string | null) => void
  updateApiConfig: (patch: Partial<ApiConfig>) => void
  updateProviderConfig: (provider: ImageProviderId, patch: Partial<ProviderEndpointConfig>) => void
  updatePixAiParams: (patch: Partial<PixAiParams>) => void
  updateGptParams: (patch: Partial<GptParams>) => void
  updateGeminiParams: (patch: Partial<GeminiParams>) => void
  updateQwenParams: (patch: Partial<QwenParams>) => void
  updateDoubaoParams: (patch: Partial<DoubaoParams>) => void
  updateComfyUiParams: (patch: Partial<ComfyUiParams>) => void
  addHistory: (item: Omit<GenerationHistoryItem, 'id' | 'createdAt'>) => void
  removeHistoryItem: (id: string) => void
  clearHistory: () => void
}

const StudioContext = createContext<StudioContextValue | null>(null)

export function StudioProvider({ children }: { children: ReactNode }) {
  const [recipe, setRecipe] = useState<RecipeState>(() => {
    if (isNimiManaged) return EMPTY_RECIPE
    try {
      const raw = localStorage.getItem(RECIPE_KEY)
      if (!raw) return EMPTY_RECIPE
      const parsed = JSON.parse(raw)
      return {
        portrait: parsed.portrait ?? null,
        costume: parsed.costume ?? null,
        pose: parsed.pose ?? null,
        extraImages: Array.isArray(parsed.extraImages) ? parsed.extraImages : [],
      }
    } catch {
      return EMPTY_RECIPE
    }
  })

  const [apiConfig, setApiConfig] = useState<ApiConfig>(() => {
    if (isNimiManaged) return DEFAULT_API_CONFIG
    try {
      const raw = localStorage.getItem(CFG_KEY)
      return raw ? mergeStoredConfig(JSON.parse(raw)) : DEFAULT_API_CONFIG
    } catch {
      return DEFAULT_API_CONFIG
    }
  })

  const [history, setHistory] = useState<GenerationHistoryItem[]>(() => {
    if (isNimiManaged) return []
    try {
      const raw = localStorage.getItem(HISTORY_KEY)
      return raw ? JSON.parse(raw) : []
    } catch {
      return []
    }
  })

  const [comfyConnectionVisible, setComfyConnectionVisible] = useState(false)
  const { comfyConnection, checkComfyConnection } = useComfyConnection(apiConfig.providers.comfyui.baseUrl, apiConfig.providers.comfyui.apiKey, !isNimiManaged && comfyConnectionVisible && apiConfig.activeProvider === 'comfyui')

  const [safeMode, setSafeMode] = useState<boolean>(() => {
    if (isNimiManaged) return true
    try {
      const raw = localStorage.getItem(SAFE_MODE_KEY)
      return raw === null ? true : raw !== 'false'
    } catch {
      return true
    }
  })
  const [ageGateOpen, setAgeGateOpen] = useState(false)
  const pendingUnlockCbRef = useRef<(() => void) | null>(null)
  const [poseDepthMode, setPoseDepthModeState] = useState<boolean>(() => Boolean(recipe.pose?.useDepth))
  const randomContext = useRef({ recipe, safeMode, poseDepthMode })
  useEffect(() => { randomContext.current = { recipe, safeMode, poseDepthMode } }, [recipe, safeMode, poseDepthMode])

  // 提升到根部 Provider 的生成状态，路由切换不会卸载或中断
  const [customPrompt, setCustomPrompt] = useState<string | null>(null)
  const [attemptedDraft,setAttemptedDraft] = useState<{recipe:RecipeState;prompt:string}|null>(null)
  const [generationOrigin, setGenerationOrigin] = useState<GenerationHistoryItem['origin']>()
  const [isGenerating, setIsGenerating] = useState(false)
  const [generatingModel, setGeneratingModel] = useState('')
  const [generationProgress, setGenerationProgress] = useState<GenerationProgress | null>(null)
  const [generationError, setGenerationError] = useState('')
  const isGeneratingRef = useRef(false)
  const [activeTask, setActiveTask] = useState<ActiveTask | null>(null)
  const activeTaskRef = useRef<ActiveTask | null>(null)
  const trackingRef = useRef<AbortController | null>(null)
  const historyRef = useRef(history)
  const recipeRef = useRef(recipe)
  useEffect(() => { recipeRef.current = recipe }, [recipe])
  const historyWrites = useRef<Promise<void>>(Promise.resolve())
  const nimiScope = useNimiDesktopScope()
  const activeScopeRef = useRef<NimiStudioStorageScope | null>(null)
  const lastSavedRecipeRef = useRef<RecipeState | null>(null)
  const lastSavedPromptRef = useRef<string | null | undefined>(undefined)
  const lastSavedPrefsRef = useRef<{ safeMode: boolean; stylePreset: string } | null>(null)
  const [idbHydrated, setIdbHydrated] = useState(false)

  // Nimi 模式下从 Runtime 托管存储恢复；独立前端模式下从 IndexedDB 恢复
  useEffect(() => {
    let active = true
    const resetStudioState = () => {
      trackingRef.current?.abort()
      trackingRef.current = null
      isGeneratingRef.current = false
      setIsGenerating(false)
      setGeneratingModel('')
      setGenerationProgress(null)
      setGenerationError('')
      setGenerationOrigin(undefined)
      setAttemptedDraft(null)
      lastSavedRecipeRef.current = null
      lastSavedPromptRef.current = undefined
      lastSavedPrefsRef.current = null
      recipeRef.current = EMPTY_RECIPE
      setRecipe(EMPTY_RECIPE)
      setPoseDepthModeState(false)
      historyRef.current = []
      setHistory([])
      activeTaskRef.current = null
      setActiveTask(null)
      setCustomPrompt(null)
      setSafeMode(true)
      setApiConfig(DEFAULT_API_CONFIG)
      setIdbHydrated(false)
    }

    if (isNimiManaged) {
      // oxlint-disable-next-line react/set-state-in-effect
      resetStudioState()
      if (!nimiScope || nimiScope.signal.aborted) {
        activeScopeRef.current = null
        return
      }
      activeScopeRef.current = nimiScope
      const onScopeAbort = () => {
        if (activeScopeRef.current === nimiScope) {
          activeScopeRef.current = null
          resetStudioState()
        }
      }
      nimiScope.signal.addEventListener('abort', onScopeAbort, { once: true })

      void loadNimiStudioState(nimiScope, {
        stylePreset: DEFAULT_API_CONFIG.stylePreset,
        defaultWorkflowJson: DEFAULT_API_CONFIG.comfyuiParams.workflowJson,
      }).then((restored) => {
        if (!active || nimiScope.signal.aborted || activeScopeRef.current !== nimiScope) return
        lastSavedRecipeRef.current = restored.recipe
        lastSavedPromptRef.current = restored.customPrompt
        lastSavedPrefsRef.current = restored.preferences
        recipeRef.current = restored.recipe
        setPoseDepthModeState(Boolean(restored.recipe.pose?.useDepth))
        setRecipe(restored.recipe)
        historyRef.current = restored.history
        setHistory(restored.history)
        activeTaskRef.current = restored.activeTask
        setActiveTask(restored.activeTask)
        setCustomPrompt(restored.customPrompt)
        setSafeMode(restored.preferences.safeMode)
        setApiConfig({ ...DEFAULT_API_CONFIG, stylePreset: restored.preferences.stylePreset })
        setIdbHydrated(true)
      }).catch(() => {
        if (active && !nimiScope.signal.aborted && activeScopeRef.current === nimiScope) {
          toast.error(t('无法读取浏览器存储，已暂停生成以保护待确认任务；请恢复存储后刷新'))
        }
      })
      return () => {
        active = false
        nimiScope.signal.removeEventListener('abort', onScopeAbort)
      }
    }

    Promise.all([
      idbRead<RecipeState>(RECIPE_KEY),
      idbRead<GenerationHistoryItem[]>(HISTORY_KEY),
      idbRead<ActiveTask | null>(TASK_KEY),
    ]).then(([savedRecipe, savedHistory, savedTask]) => {
      if (!active) return
      if (savedRecipe) {
        if (savedRecipe.pose?.useDepth !== undefined) {
          setPoseDepthModeState(Boolean(savedRecipe.pose.useDepth))
        }
        setRecipe({
          portrait: savedRecipe.portrait ?? null,
          costume: savedRecipe.costume ?? null,
          pose: savedRecipe.pose ?? null,
          workflowImages: savedRecipe.workflowImages ?? {},
          workflowImagesIdentity: savedRecipe.workflowImagesIdentity,
          extraImages: Array.isArray(savedRecipe.extraImages) ? savedRecipe.extraImages : [],
        })
      }
      if (Array.isArray(savedHistory)) {
        historyRef.current = savedHistory
        setHistory(savedHistory)
      }
      const restoredTask = savedTask ? migrateActiveTask(savedTask) : null
      activeTaskRef.current = restoredTask
      setActiveTask(restoredTask)
      setIdbHydrated(true)
    }).catch(() => { if (active) toast.error(t('无法读取浏览器存储，已暂停生成以保护待确认任务；请恢复存储后刷新')) })
    return () => {
      active = false
    }
  }, [nimiScope])

  useEffect(() => {
    if (!idbHydrated) return
    if (isNimiManaged) {
      const scope = activeScopeRef.current
      if (!scope || scope.signal.aborted || lastSavedRecipeRef.current === recipe) return
      lastSavedRecipeRef.current = recipe
      void saveNimiStudioRecipe(scope, recipe).catch(() => {
        if (!scope.signal.aborted && activeScopeRef.current === scope) {
          toast.error(t('配方保存失败，请检查浏览器存储空间'))
        }
      })
      return
    }
    void idbWrite(RECIPE_KEY, recipe).catch(() => toast.error(t('配方保存失败，请检查浏览器存储空间')))
    try {
      // 上传图片和附图完整保存在 IndexedDB，轻量备份不包含它们。
      localStorage.setItem(
        RECIPE_KEY,
        JSON.stringify(recipeBackup(recipe))
      )
    } catch {}
  }, [recipe, idbHydrated, nimiScope])

  useEffect(() => {
    if (!isNimiManaged || !idbHydrated) return
    const scope = activeScopeRef.current
    if (!scope || scope.signal.aborted || lastSavedPromptRef.current === customPrompt) return
    lastSavedPromptRef.current = customPrompt
    void saveNimiStudioPrompt(scope, customPrompt).catch(() => {
      if (!scope.signal.aborted && activeScopeRef.current === scope) {
        toast.error(t("提示词草稿保存失败。"))
      }
    })
  }, [customPrompt, idbHydrated, nimiScope])

  useEffect(() => {
    if (!isNimiManaged || !idbHydrated) return
    const scope = activeScopeRef.current
    if (!scope || scope.signal.aborted) return
    const prev = lastSavedPrefsRef.current
    if (prev && prev.safeMode === safeMode && prev.stylePreset === apiConfig.stylePreset) return
    const nextPrefs = { safeMode, stylePreset: apiConfig.stylePreset }
    lastSavedPrefsRef.current = nextPrefs
    void saveNimiStudioPreferences(scope, nextPrefs).catch(() => {})
  }, [safeMode, apiConfig.stylePreset, idbHydrated, nimiScope])

  useEffect(() => {
    if (isNimiManaged) return
    try {
      localStorage.setItem(CFG_KEY, JSON.stringify(apiConfig))
    } catch {}
  }, [apiConfig])

  useEffect(() => {
    if (isNimiManaged) return
    try {
      localStorage.setItem(SAFE_MODE_KEY, String(safeMode))
    } catch {}
  }, [safeMode])

  const requestUnlockNsfw = (onUnlocked?: () => void) => {
    if (!safeMode) {
      onUnlocked?.()
      return
    }
    pendingUnlockCbRef.current = onUnlocked || null
    setAgeGateOpen(true)
  }

  const confirmUnlockNsfw = () => {
    setSafeMode(false)
    setAgeGateOpen(false)
    toast.success(t('已解锁 18+ 完整图库模式'))
    const cb = pendingUnlockCbRef.current
    pendingUnlockCbRef.current = null
    cb?.()
  }

  const toggleSafeMode = () => {
    if (safeMode) {
      requestUnlockNsfw()
    } else {
      setSafeMode(true)
      toast.success(t('已开启安全模式（已隐藏 18+ 敏感分类）'))
    }
  }

  const setPortrait = (portrait: PortraitItem | null) => setRecipe((r) => ({ ...r, portrait }))
  const setCostume = (costume: CostumeItem | null) => setRecipe((r) => ({ ...r, costume }))
  const setPose = (pose: PoseItem | null) => setRecipe((r) => ({ ...r, pose }))

  const setPoseDepthMode = (val: boolean) => {
    setPoseDepthModeState(val)
    setRecipe((r) => {
      if (!r.pose || r.pose.source === 'upload' || Boolean(r.pose.useDepth) === val) return r
      return { ...r, pose: { ...r.pose, useDepth: val } }
    })
  }

  const toggleRecipePoseDepth = () => {
    const next = !(recipe.pose?.useDepth ?? poseDepthMode)
    setPoseDepthMode(next)
    toast.success(next ? t('已切换姿势图为：深度图 (Depth)') : t('已切换姿势图为：素体白模'))
  }

  const togglePortrait = (item: PortraitItem) => {
    const remove = recipe.portrait?.id === item.id
    setRecipe((r) => ({ ...r, portrait: remove ? null : item }))
    toast.success(remove ? t('已移除人像') : t('已选人像：{name}', { name: portraitStyle(item) }))
  }
  const toggleCostume = (item: CostumeItem) => {
    const remove = recipe.costume?.id === item.id && (recipe.costume.selectedView || 'front') === (item.selectedView || 'front')
    setRecipe((r) => ({ ...r, costume: remove ? null : item }))
    toast.success(remove ? t('已移除服装') : t('已选服装：{name}', { name: costumeName(item) }))
  }
  const togglePose = (item: PoseItem) => {
    const useDepth = item.source === 'upload' ? false : (item.useDepth ?? poseDepthMode)
    const remove = recipe.pose?.id === item.id && Boolean(recipe.pose?.useDepth) === useDepth
    setRecipe((r) => ({ ...r, pose: remove ? null : { ...item, useDepth } }))
    toast.success(remove ? t('已移除姿势') : t('已选姿势：{name}（{angle}）', { name: poseName(item), angle: `${term(item.角度)}${useDepth ? t(' · 深度图') : ''}` }))
  }

  const addExtraImage = (item: { name: string; url: string }) => {
    const newImg: ExtraReferenceImage = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: item.name || '附加参考',
      url: item.url,
    }
    setRecipe((r) => ({
      ...r,
      extraImages: [...(r.extraImages || []), newImg],
    }))
    toast.success(t('已添加附加参考图'))
  }

  const removeExtraImage = (id: string) => {
    setRecipe((r) => ({
      ...r,
      extraImages: (r.extraImages || []).filter((x) => x.id !== id),
    }))
  }

  const updateExtraImageName = (id: string, name: string) => {
    setRecipe((r) => ({
      ...r,
      extraImages: (r.extraImages || []).map((x) => (x.id === id ? { ...x, name } : x)),
    }))
  }

  const setWorkflowImage = (nodeId: string, image: ExtraReferenceImage | null, identity: string) => {
    if (identity !== workflowIdentity(apiConfig.comfyuiParams.workflowJson)) return
    setRecipe((r) => {
      const workflowImages = r.workflowImagesIdentity === identity ? { ...r.workflowImages } : {}
      if (image) workflowImages[nodeId] = image
      else delete workflowImages[nodeId]
      return { ...r, workflowImages, workflowImagesIdentity: identity }
    })
  }

  const activeComfyParams = apiConfig.comfyuiParams
  useEffect(() => {
    if (isNimiManaged || !idbHydrated) return
    const cp = activeComfyParams
    const identity = workflowIdentity(cp.workflowJson)
    const workflow = parseParameterWorkflow(cp.workflowJson)
    const mapped = [cp.portraitNodeId, cp.costumeNodeId, cp.poseNodeId, cp.stitchedNodeId]
    const ids = new Set(Object.entries(workflow || {}).filter(([id, node]) => !mapped.includes(id) && typeof node.inputs.image === 'string').map(([id]) => id))
    // IndexedDB 恢复与工作流变更同步时清理失效映射。
    // oxlint-disable-next-line react/set-state-in-effect
    setRecipe((r) => {
      const entries = Object.entries(r.workflowImages || {})
      const kept = r.workflowImagesIdentity === identity ? entries.filter(([id]) => ids.has(id)) : []
      if (entries.length === kept.length && r.workflowImagesIdentity === identity) return r
      return { ...r, workflowImages: Object.fromEntries(kept), workflowImagesIdentity: identity }
    })
  }, [activeComfyParams, idbHydrated])

  const clearRecipe = () => {
    setRecipe({ portrait: null, costume: null, pose: null, extraImages: [] })
    toast.success(t('已清空配方'))
  }

  const randomizeRecipe = (pools: { portraits?: PortraitItem[]; costumes?: CostumeItem[]; poses?: PoseItem[] }) => {
    const posePool = safeMode ? (pools.poses || []).filter((p) => !isNsfwPose(p)) : pools.poses || []
    const costumePool = (pools.costumes || []).filter((c) => !c.source && c.一级分类 !== '二次元' && (!safeMode || !isNsfwCostume(c)))
    const portraitPool = pools.portraits || []

    setRecipe((prev) => ({
      ...prev,
      portrait: portraitPool.length
        ? portraitPool[Math.floor(Math.random() * portraitPool.length)]
        : prev.portrait,
      costume: costumePool.length
        ? costumePool[Math.floor(Math.random() * costumePool.length)]
        : prev.costume,
      pose: posePool.length
        ? { ...posePool[Math.floor(Math.random() * posePool.length)], useDepth: poseDepthMode }
        : prev.pose,
    }))
    toast.success(safeMode ? t('已随机抽取一套角色配方（安全模式）') : t('已随机抽取一套角色配方'))
  }

  const randomizeSlot = (slot: ReferenceSlot, scope: RandomScope, pools: ReferencePools, expectedId?: string | null) => {
    const current = randomContext.current
    if (expectedId !== undefined && (current.recipe[slot]?.id ?? null) !== expectedId) {
      toast.info(t('参考已更改，本次换样已取消'))
      return
    }
    const next = randomSlot(current.recipe, slot, scope, {
      ...pools,
      costumes: (pools.costumes || []).filter((item) => !current.safeMode || !isNsfwCostume(item)),
      poses: (pools.poses || []).filter((item) => !current.safeMode || !isNsfwPose(item)),
    }, current.poseDepthMode)
    if (!next) {
      toast.info(scope === 'similar' ? t('没有其他同类素材，可切到“全部”再试') : t('没有其他可用素材'))
      return
    }
    setRecipe((previous) => ({ ...previous, [slot]: next[slot] }))
    toast.success(t('已更换{slot}，其他参考保持不变', { slot: t({ portrait: '人像', costume: '服装', pose: '姿势' }[slot]) }))
  }

  const updateApiConfig = (patch: Partial<ApiConfig>) => {
    setApiConfig((prev) => {
      const next = { ...prev, ...patch }
      if (patch.activeProvider && patch.useProxy === undefined) {
        next.useProxy = shouldEnableProxyByDefault(patch.activeProvider)
      }
      return next
    })
  }

  const updateProviderConfig = (provider: ImageProviderId, patch: Partial<ProviderEndpointConfig>) => {
    setApiConfig((prev) => ({
      ...prev,
      providers: {
        ...prev.providers,
        [provider]: {
          ...prev.providers[provider],
          ...patch,
        },
      },
      ...(provider === 'pixai' && patch.model ? { pixaiParams: { ...prev.pixaiParams, mode: 'default' as const } } : {}),
    }))
  }

  const updatePixAiParams = (patch: Partial<PixAiParams>) => {
    setApiConfig((prev) => ({ ...prev, pixaiParams: { ...prev.pixaiParams, ...patch } }))
  }

  const updateGptParams = (patch: Partial<GptParams>) => {
    setApiConfig((prev) => ({ ...prev, gptParams: { ...prev.gptParams, ...patch } }))
  }

  const updateGeminiParams = (patch: Partial<GeminiParams>) => {
    setApiConfig((prev) => ({ ...prev, geminiParams: { ...prev.geminiParams, ...patch } }))
  }

  const updateQwenParams = (patch: Partial<QwenParams>) => {
    setApiConfig((prev) => ({ ...prev, qwenParams: { ...prev.qwenParams, ...patch } }))
  }

  const updateDoubaoParams = (patch: Partial<DoubaoParams>) => {
    setApiConfig((prev) => ({ ...prev, doubaoParams: { ...prev.doubaoParams, ...patch } }))
  }

  const updateComfyUiParams = (patch: Partial<ComfyUiParams>) => {
    setApiConfig((prev) => ({ ...prev, comfyuiParams: { ...prev.comfyuiParams, ...patch } }))
  }

  const persistHistory = (update: (current: GenerationHistoryItem[]) => GenerationHistoryItem[]) => {
    if (isNimiManaged) {
      const scope = activeScopeRef.current
      if (!scope || scope.signal.aborted) {
        return Promise.reject(new Error('Nimi account storage is unavailable'))
      }
      const write = historyWrites.current.catch(() => {}).then(async () => {
        if (scope.signal.aborted || activeScopeRef.current !== scope) return
        const next = update(historyRef.current)
        await saveNimiStudioHistory(scope, next)
        if (scope.signal.aborted || activeScopeRef.current !== scope) return
        historyRef.current = next
        setHistory(next)
      })
      historyWrites.current = write
      return write
    }
    const write = historyWrites.current.catch(() => {}).then(async () => {
      const next = update(historyRef.current)
      await idbWrite(HISTORY_KEY, next)
      historyRef.current = next
      setHistory(next)
    })
    historyWrites.current = write
    return write
  }
  const addHistory = (item: Omit<GenerationHistoryItem, 'id' | 'createdAt'>) => {
    void persistHistory((current) => [{ ...item, id: crypto.randomUUID(), createdAt: Date.now() }, ...current].slice(0, 30)).catch(() => toast.error(t('历史记录保存失败')))
  }
  const removeHistoryItem = (id: string) => {
    const scope = isNimiManaged ? activeScopeRef.current : null
    const removed = historyRef.current.find((x) => x.id === id)
    void persistHistory((current) => current.filter((x) => x.id !== id))
      .then(() => {
        if (scope && removed && !scope.signal.aborted && activeScopeRef.current === scope) {
          void removeUnreferencedNimiAssets(scope, [removed.imageUrl], {
            recipe: recipeRef.current,
            history: historyRef.current,
            activeTask: activeTaskRef.current,
          })
        }
        toast.success(t('已删除该条记录'))
      })
      .catch(() => toast.error(t('删除失败')))
  }
  const clearHistory = () => {
    const scope = isNimiManaged ? activeScopeRef.current : null
    const removedUrls = historyRef.current.map((x) => x.imageUrl)
    void persistHistory(() => [])
      .then(() => {
        if (!isNimiManaged) {
          localStorage.removeItem(HISTORY_KEY)
        } else if (scope && !scope.signal.aborted && activeScopeRef.current === scope) {
          void removeUnreferencedNimiAssets(scope, removedUrls, {
            recipe: recipeRef.current,
            history: historyRef.current,
            activeTask: activeTaskRef.current,
          })
        }
        toast.success(t('已清空记录'))
      })
      .catch(() => toast.error(t('清空记录失败')))
  }


  const saveActive = async (value: ActiveTask | null) => {
    if (isNimiManaged) {
      const scope = activeScopeRef.current
      if (!scope || scope.signal.aborted) {
        throw new Error('Nimi account storage is unavailable')
      }
      await saveNimiStudioActiveTask(scope, value)
      if (scope.signal.aborted || activeScopeRef.current !== scope) return
      activeTaskRef.current = value
      setActiveTask(value)
      return
    }
    await idbWrite(TASK_KEY, value)
    activeTaskRef.current = value
    setActiveTask(value)
  }
  const completeGeneration = async (result: {imageUrl: string; modelUsed: string; providerUsed: GenerationHistoryItem['provider']}, record: ActiveTask, signal: AbortSignal) => {
    const scope = isNimiManaged ? activeScopeRef.current : null
    const effectiveSignal = scope ? AbortSignal.any([scope.signal, signal]) : signal
    effectiveSignal.throwIfAborted()
    const imageUrl = await durableImage(result.imageUrl)
    effectiveSignal.throwIfAborted()
    const id = taskHistoryId(record.task)
    await persistHistory((current) => {
      effectiveSignal.throwIfAborted()
      return [{ id, createdAt: Date.now(), imageUrl, origin:record.origin, provider: result.providerUsed, model: result.modelUsed, prompt: record.prompt, recipeSummary: record.summary, snapshot: record.snapshot }, ...current.filter((x) => x.id !== id)].slice(0, 30)
    })
    effectiveSignal.throwIfAborted()
    await saveActive(null)
    toast.success(t('角色图已完成并保存'))
  }
  const resumeGeneration = async () => {
    const record = activeTaskRef.current
    if (!record?.task || isGeneratingRef.current) return
    setGenerationOrigin(record.origin)
    setAttemptedDraft(record.snapshot?{recipe:record.snapshot.recipe,prompt:record.prompt}:null)
    isGeneratingRef.current = true
    setIsGenerating(true)
    setGenerationError('')
    const controller = new AbortController()
    trackingRef.current = controller
    try {
      await saveActive({ ...record, paused: false })
      const result = record.task.provider === 'nimi'
        ? await resumeNimiCharacterImage(record.task.jobId, controller.signal)
        : record.task.provider === 'pixai'
        ? await resumePixAiTask({ task: record.task, apiKey: apiConfig.providers.pixai.apiKey, onProgress: setGenerationProgress, signal: controller.signal })
        : await resumeComfyTask({ task: record.task, apiKey: apiConfig.providers.comfyui.apiKey, timeoutSec: apiConfig.comfyuiParams.timeoutSec, onProgress: setGenerationProgress, signal: controller.signal })
      controller.signal.throwIfAborted()
      await completeGeneration(result, record, controller.signal)
    } catch (e) {
      if ((record.task?.provider === 'nimi' && getNimiRuntimeScenarioJobTerminalStatusFromError(e) !== null) || e instanceof PixAiRejectedError || e instanceof PixAiTerminalError || e instanceof ComfySubmissionRejectedError || (e instanceof ComfyTaskError && e.reason === 'failed')) { try { await saveActive(null) } catch { toast.error(t('任务记录清除失败')) } }
      if (!controller.signal.aborted) setGenerationError(e instanceof Error ? e.message : t('无法确认任务状态，记录已保留'))
    }
    finally { isGeneratingRef.current = false; setIsGenerating(false) }
  }
  const stopTracking = async () => {
    trackingRef.current?.abort()
    const record = activeTaskRef.current
    if (!record) return
    try { await saveActive({ ...record, paused: true }); setGenerationError(t('已暂停本地跟踪，任务记录已保留；服务器任务继续执行')) }
    catch { toast.error(t('暂停状态保存失败，原任务记录仍保留')) }
  }
  const abandonTask = async () => {
    if (isGeneratingRef.current) return
    if (!window.confirm(t('放弃本地恢复记录？这不会取消服务器任务，重新生成可能再次扣除额度。'))) return
    try { await saveActive(null); setGenerationError(t('已放弃本地记录；服务器任务可能仍在执行')) }
    catch { toast.error(t('任务记录清除失败')) }
  }
  const recoverPixAiTask = async (taskId: string) => {
    const record = activeTaskRef.current
    if (!record || record.task || record.provider !== 'pixai' || isGeneratingRef.current) return
    if (!/^[a-zA-Z0-9_-]+$/.test(taskId.trim())) { toast.error(t('任务编号格式无效')); return }
    try {
      await saveActive({ ...record, unknown: false, task: { provider: 'pixai', taskId: taskId.trim(), baseUrl: record.baseUrl || PROVIDER_META.pixai.defaultBaseUrl, model: record.snapshot?.models.pixai?.model || PIXAI_MODEL, submittedAt: Date.now(), useProxy: true } })
      await resumeGeneration()
    } catch { toast.error(t('恢复记录保存失败')) }
  }
  const runtimeReady = useNimiRuntimeReady()
  const resumeOnActivation = useEffectEvent(() => { void resumeGeneration() })
  // 刷新、重新激活与恢复联网只查询已有任务，不重新提交。
  useEffect(() => {
    if (!idbHydrated || !runtimeReady) return
    const resume = () => {
      if (document.visibilityState === 'visible' && activeTaskRef.current?.task && !activeTaskRef.current.paused && !isGeneratingRef.current) resumeOnActivation()
    }
    resume()
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => { window.removeEventListener('online', resume); document.removeEventListener('visibilitychange', resume) }
  }, [idbHydrated, runtimeReady, apiConfig.providers.comfyui.apiKey, apiConfig.providers.pixai.apiKey])
  useEffect(() => () => trackingRef.current?.abort(), [])
  const startGeneration = async (overridePrompt?: string, remoteRecipe?: RecipeState, accepted?: (id:string)=>void) => {
    if (isGeneratingRef.current) return
    if (isNimiManaged && !remoteRecipe) {
      const gate = await requireDesktopImageRuntime(t('生成角色图'))
      if (isNimiConnectionRequiredResult(gate)) {
        if (gate.prompted || gate.reason === 'connecting') return
        const msg = t('请在 Nimi Home 检查登录状态和本应用的访问权限。')
        setGenerationError(msg)
        toast.error(msg)
        return
      }
    }
    if (!idbHydrated) return
    if (activeTaskRef.current) { toast.error(t('存在待确认任务，请先恢复或明确放弃记录')); return }
    const configSnapshot = apiConfig
    const recipeSnapshot = remoteRecipe ?? (!isNimiManaged && apiConfig.activeProvider === 'pixai' ? { ...recipe, workflowImages: {}, workflowImagesIdentity: undefined } : recipe)
    const finalPrompt = overridePrompt ?? customPrompt ?? buildRecipePrompt(recipeSnapshot, configSnapshot.stylePreset, !isNimiManaged && configSnapshot.activeProvider === 'comfyui' && recipeSnapshot.workflowImagesIdentity === workflowIdentity(configSnapshot.comfyuiParams.workflowJson) ? Object.values(recipeSnapshot.workflowImages || {}) : [])
    let record: ActiveTask = { origin: remoteRecipe ? 'web' : 'desktop', provider: isNimiManaged ? 'nimi' : configSnapshot.activeProvider, baseUrl: isNimiManaged ? undefined : configSnapshot.providers[configSnapshot.activeProvider].baseUrl, prompt: finalPrompt, summary: [recipeSnapshot.portrait?.发型名称, recipeSnapshot.costume?.服装名称, recipeSnapshot.pose?.姿势名称].filter(Boolean).join(' + ') || '自定义合成' }
    setGenerationOrigin(record.origin)
    setAttemptedDraft({ recipe: recipeSnapshot, prompt: finalPrompt })
    isGeneratingRef.current = true
    setIsGenerating(true)
    setGeneratingModel(isNimiManaged ? 'Nimi Runtime' : PROVIDER_META[configSnapshot.activeProvider].models.find((model) => model.value === configSnapshot.providers[configSnapshot.activeProvider].model)?.label || PROVIDER_META[configSnapshot.activeProvider].shortName)
    setGenerationError('')
    setGenerationProgress(null)
    const controller = new AbortController()
    trackingRef.current = controller
    try {
      record.snapshot = await snapshotGeneration(recipeSnapshot, configSnapshot, finalPrompt)
      controller.signal.throwIfAborted()
      if (!isNimiManaged && ['comfyui', 'pixai'].includes(configSnapshot.activeProvider)) await idbWrite(TASK_KEY, null)
      const result = isNimiManaged
        ? await generateNimiCharacterImage({
            recipe: record.snapshot.recipe,
            prompt: finalPrompt,
            signal: controller.signal,
            captureJob: async (jobId) => {
              record = { ...record, task: { provider: 'nimi', jobId }, paused: controller.signal.aborted }
              await saveActive(record)
              accepted?.(jobId)
            },
          })
        : await generateCharacterImage({ recipe: recipeSnapshot, prompt: finalPrompt, config: configSnapshot, onProgress: setGenerationProgress, signal: controller.signal,
        onSubmitting: async (prepared) => {
          controller.signal.throwIfAborted()
          if (record.snapshot && prepared) {
            if ('provider' in prepared) record.snapshot.submittedPixAiPayload = prepared.payload
            else record.snapshot.submittedWorkflowJson = JSON.stringify(prepared.workflow)
          }
          await saveActive({ ...record, unknown: true })
          controller.signal.throwIfAborted()
        },
        onSubmitted: async (task) => {
          record = { ...record, task, unknown: false, paused: controller.signal.aborted }
          activeTaskRef.current = record
          setActiveTask(record)
          await saveActive(record)
        },
      })
      controller.signal.throwIfAborted()
      await completeGeneration(result, record, controller.signal)
    } catch (e) {
      if (controller.signal.aborted) return
      if ((record.task?.provider === 'nimi' && getNimiRuntimeScenarioJobTerminalStatusFromError(e) !== null) || e instanceof PixAiRejectedError || e instanceof PixAiTerminalError || e instanceof ComfySubmissionRejectedError || (e instanceof ComfyTaskError && e.reason === 'failed')) {
        try { await saveActive(null) } catch { toast.error(t('任务失败记录未能清除，请放弃记录后重试')) }
      }
      const msg = e instanceof Error ? e.message : t('调用失败')
      setGenerationError(msg)
      toast.error(msg.split('\n')[0])
      if(accepted)throw e
    } finally { isGeneratingRef.current = false; setIsGenerating(false) }
  }

  useEffect(() => {
    if (!isNimiManaged || !idbHydrated) return
    bindDesktopStudio({
      recipe, prompt: effectiveRecipePrompt(recipe,apiConfig.stylePreset,customPrompt), automatic:customPrompt===null,
      describe: selected => effectiveRecipePrompt(selected,apiConfig.stylePreset,null), history,
      busy: isGenerating || !!activeTask, error: generationError,
      async save(selected, prompt) {
        const scope = activeScopeRef.current
        if (!scope || scope.signal.aborted) {
          throw new Error('Nimi account storage is unavailable')
        }
        await saveNimiStudioRecipe(scope, selected)
        await saveNimiStudioPrompt(scope, prompt)
        if (scope.signal.aborted || activeScopeRef.current !== scope) return
        lastSavedRecipeRef.current = selected
        lastSavedPromptRef.current = prompt
        recipeRef.current = selected
        setRecipe(selected)
        setCustomPrompt(prompt)
      },
      generate(selected, prompt) {
        if (isGeneratingRef.current || activeTaskRef.current) throw new Error('电脑上有一项待完成的生成任务')
        return new Promise<string>((resolve,reject)=>{
          void startGeneration(prompt,selected,resolve).then(()=>reject(new Error('未取得电脑的生成任务编号')),reject)
        })
      },
    })
    return () => bindDesktopStudio(null)
  })

  return (
    <StudioContext.Provider
      value={{
        comfyConnection, checkComfyConnection, setComfyConnectionVisible,
        hydrated: idbHydrated,
        activeTask, resumeGeneration, stopTracking, abandonTask, recoverPixAiTask,
        recipe,
        apiConfig,
        history,
        safeMode,
        toggleSafeMode,
        requestUnlockNsfw,
        poseDepthMode,
        setPoseDepthMode,
        toggleRecipePoseDepth,
        customPrompt,
        setCustomPrompt,
        generationOrigin,
        attemptedDraft,
        isGenerating,
        generatingModel,
        generationProgress,
        generationError,
        startGeneration,
        setImageOptions: (imageOptions) => setRecipe((current) => ({ ...current, imageOptions })),
        setPortrait,
        setCostume,
        setPose,
        togglePortrait,
        toggleCostume,
        togglePose,
        addExtraImage,
        removeExtraImage,
        updateExtraImageName,
        setWorkflowImage,
        clearRecipe,
        randomizeRecipe,
        randomizeSlot,
        updateApiConfig,
        updateProviderConfig,
        updatePixAiParams,
        updateGptParams,
        updateGeminiParams,
        updateQwenParams,
        updateDoubaoParams,
        updateComfyUiParams,
        addHistory,
        removeHistoryItem,
        clearHistory,
      }}
    >
      {children}

      <AlertDialog open={ageGateOpen} onOpenChange={setAgeGateOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('🔞 年龄确认与免责声明（NSFW 18+）')}</AlertDialogTitle>
            <AlertDialogDescription className="space-y-2 text-left leading-relaxed">
              <span className="block">
                {t('关闭「安全模式 (SFW)」后，图库将显示包含成人向艺术参考的敏感分类：')}
              </span>
              <span className="block rounded-lg bg-muted p-2.5 text-xs text-foreground">
                • {tn('{lib}：全身单人・性感系（399 张）、双人缠绵（275 张）', { lib: <strong>{t('动作姿势库')}</strong> })}
                <br />• {tn('{lib}：内衣・睡衣（199 套）、性感穿搭（140 套）', { lib: <strong>{t('服装穿搭库')}</strong> })}
              </span>
              <span className="block text-xs">
                <strong>{t('免责声明')}</strong>{t('：')}
                <br />1. {tn('{label}：未满 18 周岁的未成年人严禁关闭安全模式或浏览上述敏感分类。', { label: <strong>{t('年龄限制')}</strong> })}
                <br />2. {tn('{label}：原有图鉴素材来自 ギア（@giaaibusi）；二次元服装来自 たき AI · CharaDB，适用独立来源条件，禁止真人、未成年人用途及图片再分发，首次使用须确认。', { label: <strong>{t('来源说明')}</strong> })}
                <br />3. {tn('{label}：本工具与素材{rule}，使用者须自行承担一切法律责任。', { label: <strong>{t('合法使用')}</strong>, rule: <strong>{t('仅供 AI 绘画学习与合法艺术创作使用，严禁用于任何违法违规、色情传播或侵害他人肖像权（如未经授权的真人换脸）等用途')}</strong> })}
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => {
                pendingUnlockCbRef.current = null
              }}
            >
              {t('保持安全模式')}
            </AlertDialogCancel>
            <AlertDialogAction onClick={confirmUnlockNsfw}>
              {t('我已年满 18 岁并同意免责声明')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </StudioContext.Provider>
  )
}

// oxlint-disable-next-line react/only-export-components
export function useStudio() {
  const ctx = useContext(StudioContext)
  if (!ctx) throw new Error('useStudio must be used within StudioProvider')
  return ctx
}
