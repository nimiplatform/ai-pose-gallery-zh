import { t } from '@/i18n'
import { outputRatios, type ImageOptions } from '@/types/gallery'

export function ImageOptionsFields({
  value = {},
  onChange,
  disabled,
}: {
  value?: ImageOptions
  onChange: (options: ImageOptions) => void
  disabled?: boolean
}) {
  const control = 'mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm'
  return (
    <fieldset className="grid min-w-0 grid-cols-2 gap-3 text-sm" disabled={disabled}>
      <label>
        {t('输出比例')}
        <select
          className={control}
          value={value.aspectRatio ?? ''}
          onChange={(event) => onChange({ ...value, aspectRatio: event.target.value || undefined })}
        >
          <option value="">{t('模型默认')}</option>
          {outputRatios.map((ratio) => <option key={ratio} value={ratio}>{ratio}</option>)}
        </select>
      </label>
      <label>
        {t('随机种子')}
        <input
          className={control}
          type="number"
          min={0}
          max={Number.MAX_SAFE_INTEGER}
          step={1}
          placeholder={t('模型默认')}
          value={value.seed ?? ''}
          onChange={({ currentTarget }) => {
            if (currentTarget.validity.valid)
              onChange({ ...value, seed: currentTarget.value ? currentTarget.valueAsNumber : undefined })
          }}
        />
      </label>
      <label className="col-span-2">
        {t('反向提示词')}
        <textarea
          className={control}
          rows={2}
          maxLength={32768}
          value={value.negativePrompt ?? ''}
          onChange={(event) => onChange({ ...value, negativePrompt: event.target.value || undefined })}
        />
      </label>
    </fieldset>
  )
}
