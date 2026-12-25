import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { ModelProviderRoute, ReasoningMap, ReasoningLevel } from '../../contracts/api';
import { useTranslation } from '../../i18n/react';

const initial: ReasoningMap = { low: 'low', medium: 'medium', high: 'high' };
const defaultValue = (level: ReasoningLevel) => level === 'off' ? null : level;

export function ModelReasoningEfforts({ route, value, onChange }: {
  route: ModelProviderRoute; value?: ReasoningMap | false; onChange: (value?: ReasoningMap) => void;
}) {
  const { t } = useTranslation('settings');
  const [typing, setTyping] = useState<{ id: string; value: string }>();
  const keys = route.reasoningKeys;
  if (!keys?.length) return null;
  const entries = value ? Object.entries(value) as [ReasoningLevel, string | null][] : [];
  const available = keys.filter(key => !entries.some(([id]) => id === key));
  const last = Math.max(-1, ...entries.map(([id]) => keys.indexOf(id)));
  const next = available.find(key => keys.indexOf(key) > last) ?? available[0];
  const fixed = route.fixedReasoningValues;
  const field = 'apple-input h-8 min-w-0 flex-1 px-2 text-[13px]';
  function change(index: number, id: ReasoningLevel, wire: string | null) {
    onChange(Object.fromEntries(entries.map((pair, i) => i === index ? [id, wire] : pair)));
  }
  return (
    <div className="space-y-2">
      <label className="flex items-center justify-between text-[13px] font-medium">
        {t('models.reasoning.title')}
        <input
          type="checkbox"
          role="switch"
          checked={!!value}
          onChange={e => { setTyping(undefined); onChange(e.target.checked ? initial : undefined); }}
        />
      </label>
      {value && (
        <>
          <p className="text-[12px] text-[var(--text-secondary)]">
            {t(fixed ? 'models.reasoning.fixedHint' : 'models.reasoning.customHint')}
          </p>
          {entries.map(([id, wire], i) => (
            <div className="flex items-center gap-2" key={id}>
              <select
                aria-label={t('models.reasoning.levelAria', { index: i + 1 })}
                className={field}
                value={id}
                onChange={event => {
                  const to = event.currentTarget.value as ReasoningLevel;
                  const carry = !fixed && wire && wire !== id && id !== 'off' && to !== 'off';
                  change(i, to, carry ? wire : defaultValue(to));
                }}
              >
                {keys.map(key => <option key={key} value={key} disabled={key !== id && !available.includes(key)}>{key}</option>)}
              </select>
              <input
                disabled={fixed || id === 'off'}
                aria-label={t('models.reasoning.wireAria', { level: id })}
                className={field}
                autoComplete="off"
                spellCheck={false}
                placeholder={id === 'off' ? t('models.reasoning.defaultPlaceholder') : id}
                value={typing?.id === id ? typing.value : wire ?? ''}
                onBlur={() => setTyping(undefined)}
                onChange={event => {
                  const text = event.target.value;
                  setTyping({ id, value: text });
                  change(i, id, text.trim() || defaultValue(id));
                }}
              />
              <button
                type="button"
                aria-label={t('models.reasoning.removeAria', { level: id })}
                onClick={() => onChange(Object.fromEntries(entries.filter(([key]) => key !== id)))}
              >
                <X size={15} />
              </button>
            </div>
          ))}
          {next && (
            <button
              type="button"
              className="text-link flex items-center gap-1 text-[12px]"
              onClick={() => onChange({ ...value, [next]: defaultValue(next) })}
            >
              <Plus size={13} />{t('models.reasoning.addLevel')}
            </button>
          )}
          {!entries.some(([id]) => id !== 'off') && (
            <p role="alert" className="text-[12px]">{t('models.reasoning.requireNonOff')}</p>
          )}
        </>
      )}
    </div>
  );
}
