import { ImageOptionsFields } from '@/components/studio/ImageOptionsFields'
import { t, useLang } from '@/i18n'
import { ImageModelPill, imageHead } from '@/nimi/image-model'
import { LanguageMenu } from '@/components/common/LanguageSwitch'
import { useEffect, useRef, useState } from 'react'
import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiAppScope,
  type NimiShellElement,
  type NimiShellEvents,
} from '@nimiplatform/app-shell'
import {
  ArrowDownToLine,
  Check,
  ChevronLeft,
  ChevronRight,
  ImagePlus,
  Layers,
  Sparkles,
  X,
} from 'lucide-react'
import {
  parts,
  type Card,
  type Part,
  type Picked,
  type Selection,
  type StudioInfo,
} from '@/nimi/gallery-contract'
import { idbRead } from '@/lib/idbStorage'
import { connectGallery, type GalleryConnection } from './connection'
import {
  deriveWebShellStateFromSnapshot,
  reduceWebShellRevoked,
  reduceWebShellScopeChange,
  reduceWebShellStateChange,
  type WebShellViewState,
} from './session-state'
import icon from '../../assets/app-icon.png'

const label = { pose: '姿势', costume: '服装', portrait: '人像' }
const problem = (error: unknown) => (error instanceof Error ? error.message : String(error))

function useImage(
  connection: GalleryConnection | null,
  op: 'picture.read' | 'result.read',
  input: Record<string, unknown> | null,
) {
  const [state, setState] = useState({ url: '', error: '' })
  const key = JSON.stringify(input)
  useEffect(() => {
    let active = true,
      objectUrl = ''
    setState({ url: '', error: '' })
    if (connection && key !== 'null')
      void connection.picture(op, JSON.parse(key)).then(
        (blob) => {
          if (active) {
            objectUrl = URL.createObjectURL(blob)
            setState({ url: objectUrl, error: '' })
          }
        },
        (e) => {
          if (active) setState({ url: '', error: problem(e) })
        },
      )
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [connection, op, key])
  return state
}
function Thumb({
  connection,
  part,
  item,
  title,
}: {
  connection: GalleryConnection
  part: Part
  item: Picked
  title: string
}) {
  const src = useImage(connection, 'picture.read', { part, item, variant: 'thumb' })
  return src.url ? (
    <img src={src.url} alt={title} />
  ) : (
    <span className="atlas-placeholder" title={src.error || undefined}>
      {src.error ? t('图片暂不可用') : t('载入中…')}
    </span>
  )
}
type Preview =
  | { kind: 'ref'; part: Part; item: Picked; title: string }
  | { kind: 'result'; id: string; title: string }
function Viewer({
  connection,
  value,
  close,
}: {
  connection: GalleryConnection | null
  value: Preview
  close: () => void
}) {
  const original = value.kind === 'ref'
  const { url, error } = useImage(
    connection,
    original ? 'picture.read' : 'result.read',
    original ? { part: value.part, item: value.item, variant: 'original' } : { id: value.id },
  )
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog className="atlas-viewer" ref={dialog} onCancel={close}>
      <div className="atlas-actions">
        <h2>{value.title}</h2>
        <button onClick={close} aria-label={t('关闭预览')}>
          <X size={18} />
        </button>
      </div>
      {url ? <img src={url} alt={value.title} /> : <p role="status">{error || t('正在从电脑读取图片…')}</p>}
      {url && (
        <a href={url} download={value.title}>
          <ArrowDownToLine size={16} /> {t('下载图片')}
        </a>
      )}
    </dialog>
  )
}
// The mounted Web view owns its draft. A temporary connection loss only releases I/O.
function Workspace({ scope }: { scope: NimiAppScope | null }) {
  useLang()
  const [connection, setConnection] = useState<GalleryConnection | null>(null),
    [attempt, retry] = useState(0)
  const [connectionError, setConnectionError] = useState(''),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('')
  const [generationIssue, setGenerationIssue] = useState(false)
  const [stage, setStage] = useState<StudioInfo | null>(null),
    [selection, setSelection] = useState<Selection>({}),
    [prompt, setPrompt] = useState('')
  const [automatic, setAutomatic] = useState(true)
  const [described, setDescribed] = useState('')
  const { imageOptions, ...references } = selection
  const selectionKey = JSON.stringify(references)
  const dirty = useRef(false),
    bound = useRef(''),
    [saving, setSaving] = useState(false)
  const [part, setPart] = useState<Part>('pose'),
    [search, setSearch] = useState(''),
    [page, setPage] = useState(0),
    [full, setFull] = useState(false)
  const [cards, setCards] = useState<Card[]>([]),
    [total, setTotal] = useState(0),
    [loading, setLoading] = useState(false)
  const [viewer, setViewer] = useState<Preview | null>(null),
    [uploadSlot, setUploadSlot] = useState<Part | 'extra'>('extra')
  const [waiting, setWaiting] = useState(''),
    [historyOpen, setHistoryOpen] = useState(false)
  const uploadInput = useRef<HTMLInputElement>(null)
  const referenceTitles = useRef(new Map<string, string>())
  const labelOf = (item: Picked) =>
    referenceTitles.current.get(item.id) || (item.uploaded ? '上传图片' : item.id)
  function change(p: Selection) {
    dirty.current = true
    setSelection(p)
    setNotice('')
  }
  function updateStage(info: StudioInfo, hydrate: boolean) {
    setStage(info)
    if (hydrate && !dirty.current) {
      setSelection(info.selection)
      setAutomatic(info.automatic)
      setPrompt(info.prompt)
    }
  }
  useEffect(() => {
    if (!scope) {
      setConnection(null)
      return
    }
    let active = true
    setConnection(null)
    setConnectionError('')
    void (async () => {
      const pc = await connectGallery(scope)
      const info = await pc.call<StudioInfo>('studio.read')
      if (!active) return
      if (bound.current && bound.current !== pc.targetRef) {
        dirty.current = false
        setViewer(null)
        setWaiting('')
        setError('')
        setNotice('')
        referenceTitles.current.clear()
      }
      bound.current = pc.targetRef
      setConnection(pc)
      updateStage(info, true)
    })().catch((e) => {
      if (active) setConnectionError(problem(e))
    })
    return () => {
      active = false
    }
  }, [scope, attempt])
  useEffect(() => {
    if (!connection) return
    let live = true
    setLoading(true)
    setCards([])
    const timer = setTimeout(() => {
      void connection
        .call<{ items: Card[]; total: number }>('catalog.list', { part, offset: page * 12, search, full })
        .then(
          (result) => {
            if (!live) return
            result.items.forEach((card) => referenceTitles.current.set(card.id, card.title))
            setCards(result.items)
            setTotal(result.total)
            setLoading(false)
          },
          (e) => {
            if (live) {
              setError(problem(e))
              setLoading(false)
            }
          },
        )
    }, 120)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [connection, part, page, search, full])
  useEffect(() => {
    if (!connection || (!waiting && !stage?.busy)) return
    let live = true,
      timer: ReturnType<typeof setTimeout>
    async function watch() {
      try {
        const info = await connection!.call<StudioInfo>('studio.read')
        if (!live) return
        updateStage(info, false)
        if (!info.busy) {
          setWaiting('')
          if (waiting && info.history.some((result) => result.id === waiting)) {
            setNotice(t('电脑已保存生成结果'))
            setHistoryOpen(true)
          } else if (info.error || waiting) {
            setGenerationIssue(true)
            setError(info.error || t('尚未找到该任务的生成记录，请查看电脑合成台。'))
          }
          return
        }
        timer = setTimeout(watch, 1200)
      } catch (e) {
        if (live) {
          setWaiting('')
          setError(problem(e))
        }
      }
    }
    timer = setTimeout(watch, 1200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [connection, waiting, stage?.busy])
  useEffect(() => {
    if (!connection || !automatic) return
    let live = true
    setDescribed('')
    void connection.call<{ prompt: string }>('recipe.describe', { selection: JSON.parse(selectionKey) }).then(
      (res) => {
        if (live) {
          setPrompt(res.prompt)
          setDescribed(selectionKey)
        }
      },
      (e) => {
        if (live) setError(problem(e))
      },
    )
    return () => {
      live = false
    }
  }, [connection, automatic, selectionKey])
  async function action(effect: () => Promise<void>, generation = false) {
    if (!connection || saving) return
    setSaving(true)
    setGenerationIssue(false)
    setError('')
    setNotice('')
    try {
      await effect()
    } catch (e) {
      setGenerationIssue(generation)
      setError(problem(e))
    } finally {
      setSaving(false)
    }
  }
  async function save(generate = false) {
    await action(async () => {
      if (generate) {
        const gate = await requireNimiRuntime({
          feature: t('生成角色图'),
          action: 'ai',
          slotId: imageHead.slotId,
        })
        if (isNimiConnectionRequiredResult(gate)) {
          if (gate.prompted || gate.reason === 'connecting' || !scope || scope.signal.aborted) {
            return
          }
          if (gate.reason !== 'unavailable' || scope.features.modelSettings) {
            return
          }
        }
        const { id } = await connection!.call<{ id: string }>('studio.generate', {
          selection,
          prompt: automatic ? '' : prompt,
        })
        setWaiting(id)
        setNotice(t('已交给电脑生成'))
      } else {
        await connection!.call('recipe.save', { selection, prompt: automatic ? '' : prompt })
        dirty.current = false
        setNotice(t('配方和提示词已保存到电脑'))
      }
      updateStage(await connection!.call<StudioInfo>('studio.read'), false)
    }, generate)
  }
  async function backup() {
    const values = await Promise.all(
      [
        'pose_atlas_recipe_v3',
        'pose_atlas_history_v3',
        'pose_atlas_nimi_prompt_v1',
        'pose_atlas_active_task_v1',
      ].map((key) => idbRead(key)),
    )
    if (values.every((v) => v == null)) {
      setNotice(t('这台浏览器没有旧版记录'))
      return
    }
    const url = URL.createObjectURL(
      new Blob(
        [JSON.stringify({ recipe: values[0], history: values[1], prompt: values[2], task: values[3] })],
        { type: 'application/json' },
      ),
    )
    const a = document.createElement('a')
    a.href = url
    a.download = 'pose-atlas-browser-backup.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 60000)
  }
  const locked = !connection || saving || !!waiting || !!stage?.busy
  return (
    <div className="atlas-web">
      <header className="atlas-header">
        <div className="atlas-brand">
          <img src={icon} alt="" />
          <div>
            <b>{t('角色参考工作台')}</b>
            <small>Pose &amp; Character Atlas</small>
          </div>
        </div>
        <LanguageMenu />
      </header>
      {!connection && scope && connectionError && (
        <section role="status" className="atlas-status">
          <div>
            <b>{t('连接桌面图库')}</b>
            <p>{connectionError}</p>
          </div>
          <button onClick={() => retry((n) => n + 1)}>{t('重新连接图库')}</button>
        </section>
      )}
      {!connection && scope && !connectionError && !stage && (
        <p role="status" className="atlas-notice">
          {t('正在读取电脑图库…')}
        </p>
      )}
      {error && (
        <div role="alert" className="atlas-status">
          <span>{error}</span>
          {generationIssue ? (
            <ImageModelPill />
          ) : (
            <button onClick={() => retry((n) => n + 1)}>{t('检查连接')}</button>
          )}
        </div>
      )}
      {notice && (
        <p role="status" className="atlas-notice">
          {notice}
        </p>
      )}
      {(connection || stage) && (
        <main className="atlas-main">
          <section className="atlas-library">
            <div className="atlas-title">
              <h1>{t('参考图库')}</h1>
              <span>{t('{n} 项', { n: total.toLocaleString() })}</span>
            </div>
            <div className="atlas-controls">
              <nav aria-label={t('图库分类')}>
                {parts.map((k) => (
                  <button
                    key={k}
                    aria-pressed={part === k}
                    onClick={() => {
                      setPart(k)
                      setPage(0)
                    }}
                  >
                    {t(label[k])}
                  </button>
                ))}
              </nav>
              <label className="atlas-safe">
                <input
                  type="checkbox"
                  checked={!full}
                  onChange={(e) => {
                    if (e.target.checked || confirm(t('完整图库包含成人向参考。确认已满 18 岁并继续？'))) {
                      setFull(!e.target.checked)
                      setPage(0)
                    }
                  }}
                />
                {t('安全模式')}
              </label>
            </div>
            <input
              type="search"
              aria-label={t('搜索图库')}
              placeholder={t('搜索{name}名称、编号或关键词', { name: t(label[part]) })}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setPage(0)
              }}
            />
            <div className="atlas-grid" aria-busy={loading}>
              {connection &&
                cards.map((c) => (
                  <article key={c.id}>
                    <button
                      className="atlas-thumb"
                      onClick={() => setViewer({ kind: 'ref', part, item: { id: c.id }, title: c.title })}
                      aria-label={t('预览 {name}', { name: c.title })}
                    >
                      <Thumb connection={connection} part={part} item={{ id: c.id }} title={c.title} />
                    </button>
                    <div className="atlas-caption">
                      <span>
                        <b>{c.title}</b>
                        <small>{c.detail}</small>
                      </span>
                      <button
                        disabled={locked}
                        aria-label={t('选择 {name}', { name: c.title })}
                        aria-pressed={selection[part]?.id === c.id}
                        onClick={() =>
                          change({
                            ...selection,
                            [part]:
                              selection[part]?.id === c.id ? undefined : { id: c.id, view: c.views?.[0]?.id },
                          })
                        }
                      >
                        {selection[part]?.id === c.id ? <Check size={16} /> : <span>＋</span>}
                      </button>
                    </div>
                    {selection[part]?.id === c.id && c.views?.length && (
                      <select
                        aria-label={t('服装视图')}
                        value={selection[part]?.view}
                        onChange={(e) => change({ ...selection, [part]: { id: c.id, view: e.target.value } })}
                      >
                        {c.views.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </article>
                ))}
            </div>
            {loading && <p className="atlas-muted">{t('正在读取电脑图库…')}</p>}
            {!loading && !cards.length && connection && (
              <p className="atlas-muted">{t('没有匹配的参考图。')}</p>
            )}
            <div className="atlas-pages">
              <button aria-label={t('上一页')} disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                <ChevronLeft size={16} />
              </button>
              <span>
                {page + 1} / {Math.max(1, Math.ceil(total / 12))}
              </span>
              <button
                aria-label={t('下一页')}
                disabled={(page + 1) * 12 >= total}
                onClick={() => setPage((p) => p + 1)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </section>
          <aside className="atlas-studio">
            <div className="atlas-title">
              <h2>{t('角色合成台')}</h2>
              <Layers size={18} />
            </div>
            <div className="atlas-slots">
              {parts.map((k) => (
                <div key={k}>
                  <span>{t(label[k])}</span>
                  <b>{selection[k] ? labelOf(selection[k]!) : t('尚未选择')}</b>
                  {selection[k] && (
                    <button
                      aria-label={t('移除{name}', { name: t(label[k]) })}
                      onClick={() => change({ ...selection, [k]: undefined })}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              ))}
              {selection.extra?.map((v, i) => (
                <div key={v.id}>
                  <span>{t('附加')}</span>
                  <b>{labelOf(v)}</b>
                  <button
                    aria-label={t('移除附加参考')}
                    onClick={() =>
                      change({ ...selection, extra: selection.extra?.filter((_, n) => i !== n) })
                    }
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
            {selection.pose && !selection.pose.uploaded && (
              <label>
                <input
                  type="checkbox"
                  checked={!!selection.pose.depth}
                  onChange={(e) =>
                    change({ ...selection, pose: { ...selection.pose!, depth: e.target.checked } })
                  }
                />{' '}
                使用姿势深度图
              </label>
            )}
            <div className="atlas-upload">
              <select
                aria-label={t('上传至')}
                value={uploadSlot}
                onChange={(e) => setUploadSlot(e.target.value as Part | 'extra')}
              >
                <option value="extra">{t('附加参考')}</option>
                {parts.map((p) => (
                  <option key={p} value={p}>
                    {t(label[p])}
                  </option>
                ))}
              </select>
              <button disabled={locked} onClick={() => uploadInput.current?.click()}>
                <ImagePlus size={15} /> {t('上传图片')}
              </button>
              <input
                type="file"
                ref={uploadInput}
                hidden
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file)
                    void action(async () => {
                      const item = await connection!.upload(file)
                      referenceTitles.current.set(item.id, file.name)
                      change(
                        uploadSlot === 'extra'
                          ? { ...selection, extra: [...(selection.extra || []), item] }
                          : { ...selection, [uploadSlot]: item },
                      )
                    })
                }}
              />
            </div>
            <div className="atlas-actions">
              <span>{automatic ? t('按当前参考自动生成') : t('手写提示词')}</span>
              {!automatic && (
                <button
                  onClick={() => {
                    dirty.current = true
                    setAutomatic(true)
                  }}
                >
                  {t('重置为自动提示')}
                </button>
              )}
            </div>
            <details className="atlas-options">
              <summary>{t('生成选项')}</summary>
              <ImageOptionsFields
                value={imageOptions}
                onChange={(options) => change({ ...selection, imageOptions: options })}
                disabled={locked}
              />
            </details>
            <label className="atlas-prompt">
              {t('生成提示词')}
              <textarea
                rows={5}
                placeholder={t('描述画面、材质或风格…')}
                value={prompt}
                onChange={(e) => {
                  dirty.current = true
                  setAutomatic(false)
                  setPrompt(e.target.value)
                }}
              />
            </label>
            <div className="atlas-actions">
              <button disabled={locked} onClick={() => void save()}>
                {t('保存配方')}
              </button>
              <button
                disabled={locked || (!parts.some((k) => selection[k]) && !selection.extra?.length)}
                onClick={() =>
                  void action(async () => {
                    const result = await connection!.call<{ id: string }>('studio.stitch', { selection })
                    setViewer({ kind: 'result', id: result.id, title: t('参考拼图') })
                  })
                }
              >
                {t('预览拼图')}
              </button>
            </div>
            <button
              className="atlas-generate"
              disabled={locked || !prompt.trim() || (automatic && described !== selectionKey)}
              onClick={() => void save(true)}
            >
              <Sparkles size={17} />
              {waiting || stage?.busy ? t('电脑生成中…') : t('生成角色图')}
            </button>
            <section className="atlas-history">
              <div className="atlas-title">
                <button
                  aria-expanded={historyOpen}
                  onClick={() => {
                    setHistoryOpen(!historyOpen)
                    if (!historyOpen && connection)
                      void action(async () =>
                        updateStage(await connection.call<StudioInfo>('studio.read'), false),
                      )
                  }}
                >
                  {t('生成历史')} · {stage?.history.length || 0}
                </button>
              </div>
              {historyOpen &&
                stage?.history.map((r, i) => (
                  <button
                    key={r.id}
                    onClick={() =>
                      setViewer({ kind: 'result', id: r.id, title: t('角色图 {n}', { n: i + 1 }) })
                    }
                  >
                    <b>{r.recipeSummary}</b>
                    <small>{r.prompt}</small>
                    <small>{r.model}</small>
                  </button>
                ))}
            </section>
          </aside>
        </main>
      )}
      <footer>
        <button onClick={() => void backup().catch((e) => setError(problem(e)))}>
          {t('导出此浏览器的旧版记录')}
        </button>
      </footer>
      {viewer && <Viewer connection={connection} value={viewer} close={() => setViewer(null)} />}
    </div>
  )
}
function useNimiShellState(): WebShellViewState {
  const [state, setState] = useState<WebShellViewState>(() => {
    const shell = getNimiShell()
    return deriveWebShellStateFromSnapshot(shell?.snapshot ?? null, shell?.scope ?? null)
  })

  useEffect(() => {
    const controller = new AbortController()
    let attached: NimiShellElement | null = null
    const onStateChange = () => {
      if (!attached) return
      const shell = attached
      setState((previous) => reduceWebShellStateChange(previous, shell.snapshot, shell.scope))
    }
    const onScopeChange = (event: NimiShellEvents['nimi:scope-change']) => {
      if (!attached) return
      const shell = attached
      setState((previous) => reduceWebShellScopeChange(previous, event.detail, shell.snapshot))
    }
    const onRevoked = () => {
      setState(() => reduceWebShellRevoked())
    }

    void waitForNimiShell({ signal: controller.signal, timeoutMs: 0 })
      .then((shell) => {
        if (controller.signal.aborted) return
        attached = shell
        setState((previous) => reduceWebShellStateChange(previous, shell.snapshot, shell.scope))
        shell.addEventListener('nimi:state-change', onStateChange)
        shell.addEventListener('nimi:scope-change', onScopeChange)
        shell.addEventListener('nimi:revoked', onRevoked)
      })
      .catch(() => undefined)

    return () => {
      controller.abort()
      if (attached) {
        attached.removeEventListener('nimi:state-change', onStateChange)
        attached.removeEventListener('nimi:scope-change', onScopeChange)
        attached.removeEventListener('nimi:revoked', onRevoked)
      }
    }
  }, [])

  return state
}

export function WebGallery() {
  const { viewKey, scope, revoked } = useNimiShellState()
  if (!viewKey || revoked) return null
  return <Workspace key={viewKey} scope={scope} />
}
