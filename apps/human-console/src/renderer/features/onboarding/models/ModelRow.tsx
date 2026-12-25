import { useId, type DragEvent } from 'react';
import { ChevronDown, ChevronRight, GripVertical, Trash2 } from 'lucide-react';
import type { BootstrapStatusResponse, CatalogModel, ModelProviderRoute } from '../../../contracts/api';
import { useTranslation } from '../../../i18n/react';
import { ModelReasoningEfforts } from '../ModelReasoningEfforts';
import {
  countAssignedEmployees,
  formatCapacity,
  type EditableModelRow,
  type ModelRowFailureField,
  type ModelRowFailures,
} from './grouping';
import type { ModelRowOrder } from './useModelRows';

export interface ModelRowProps {
  model: EditableModelRow;
  rowKey: number;
  position: number;
  order: ModelRowOrder;
  route?: ModelProviderRoute;
  catalogInfo?: CatalogModel;
  assignments?: BootstrapStatusResponse['modelAssignments'];
  expanded: boolean;
  failures: ModelRowFailures;
  disabled: boolean;
  onChange: (next: EditableModelRow) => void;
  onToggle: () => void;
  onRemove: () => void;
}

function rowHalf(event: DragEvent<HTMLElement>): 'before' | 'after' {
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
}

export function ModelRow({
  model,
  rowKey,
  position,
  order,
  route,
  catalogInfo,
  assignments,
  expanded,
  failures,
  disabled,
  onChange,
  onToggle,
  onRemove,
}: ModelRowProps) {
  const { t, locale } = useTranslation('settings');
  const rowId = useId();
  const isSaved = Boolean(model.profileId);
  const assignedCount = model.profileId ? countAssignedEmployees(model.profileId, assignments) : 0;
  const assignedList = model.profileId ? assignments?.[model.profileId] : undefined;
  const deleteLocked = disabled || assignedCount > 0;
  const draggable = !expanded && !disabled;

  const failureMeta = (field: ModelRowFailureField) => {
    const key = failures.get(field);
    if (!key) return { inputProps: {}, reason: null };
    const id = `${rowId}-${field}`;
    return {
      inputProps: { 'aria-invalid': true as const, 'aria-describedby': id },
      reason: (
        <span id={id} className="dsh-error">
          {t(`models.library.rowErrors.${key}`)}
        </span>
      ),
    };
  };

  const ctx = model.contextWindow ?? catalogInfo?.contextWindow;
  const maxOut = model.maxTokens ?? catalogInfo?.maxTokens;
  const inputTypes = model.input ?? catalogInfo?.input;
  const idFailure = failureMeta('id');
  const reasoningFailure = failureMeta('reasoning');

  return (
    <div
      className="dsh-model-entry"
      data-row-key={rowKey}
      data-invalid={failures.size > 0 || undefined}
      data-dragging={order.dragging || undefined}
      data-drop-target={order.dragging ? undefined : order.target}
      draggable={draggable || undefined}
      onDragStart={
        draggable
          ? (event) => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-aotui-model-order', String(position));
              order.onStart();
            }
          : undefined
      }
      onDragEnd={order.onEnd}
      onDragOver={(event) => {
        if (!order.canDrop) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        order.onOver(rowHalf(event));
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        order.onLeave();
      }}
      onDrop={(event) => {
        if (!order.canDrop) return;
        event.preventDefault();
        order.onDrop(rowHalf(event));
      }}
    >
      {draggable && (
        <span className="dsh-model-grip" aria-hidden="true">
          <GripVertical size={13} />
        </span>
      )}
      <div className="dsh-model-row" data-expanded={expanded || undefined}>
        {expanded ? (
          <>
            <label className="dsh-model-field">
              <span className="dsh-model-field-label">{t('models.modelIdLabel')}</span>
              <input
                className="apple-input w-full min-w-0 px-2.5 py-1.5 text-[13px] font-mono"
                type="text"
                value={model.id}
                placeholder={t('models.library.modelIdPlaceholder')}
                aria-label={`${t('models.modelIdLabel')} ${position}`}
                readOnly={isSaved}
                disabled={disabled}
                {...idFailure.inputProps}
                onChange={(event) => onChange({ ...model, id: event.target.value })}
              />
              {idFailure.reason}
              {isSaved && (
                <span className="dsh-field-hint">{t('models.library.modelIdLockedHint')}</span>
              )}
            </label>
            <label className="dsh-model-field">
              <span className="dsh-model-field-label">{t('models.library.displayName')}</span>
              <input
                className="apple-input w-full min-w-0 px-2.5 py-1.5 text-[13px]"
                type="text"
                value={model.name}
                placeholder={t('models.library.displayNamePlaceholder')}
                aria-label={`${t('models.library.displayName')} ${position}`}
                disabled={disabled}
                onChange={(event) => onChange({ ...model, name: event.target.value })}
              />
            </label>
          </>
        ) : (
          <div className="dsh-model-summary" onClick={onToggle}>
            <span className="dsh-model-summary-id font-mono" data-unnamed={!model.id.trim() || undefined}>
              {model.id.trim() || t('models.modelIdLabel')}
            </span>
            {model.name.trim() && (
              <>
                {' '}
                <span className="dsh-model-summary-name">{model.name.trim()}</span>
              </>
            )}
            {assignedCount > 0 && (
              <span className="dsh-model-usage-pill">
                {t('models.library.inUseCount', { count: assignedCount })}
              </span>
            )}
          </div>
        )}

        <button
          type="button"
          className="dsh-icon-btn"
          aria-label={`${t('models.library.modelOptions')} ${position}`}
          aria-expanded={expanded}
          title={t('models.library.modelOptions')}
          onClick={(event) => {
            event.currentTarget.focus();
            onToggle();
          }}
        >
          {expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
        </button>

        <button
          type="button"
          className="dsh-icon-btn dsh-icon-btn-danger"
          aria-label={`${t('models.library.removeModel')} ${position}`}
          title={
            assignedCount > 0
              ? t('models.library.removeModelInUse')
              : t('models.library.removeModel')
          }
          disabled={deleteLocked}
          onClick={onRemove}
        >
          <Trash2 size={14} aria-hidden="true" />
        </button>

        {expanded && (
          <div className="dsh-model-advanced">
            {(ctx || maxOut || (inputTypes && inputTypes.length > 0)) && (
              <div className="dsh-model-meta-grid">
                {ctx && (
                  <div className="dsh-model-meta-item">
                    <span className="dsh-model-field-label">{t('models.library.contextWindow')}</span>
                    <span className="dsh-model-meta-value font-mono">{formatCapacity(ctx)}</span>
                  </div>
                )}
                {maxOut && (
                  <div className="dsh-model-meta-item">
                    <span className="dsh-model-field-label">{t('models.library.maxOutput')}</span>
                    <span className="dsh-model-meta-value font-mono">{formatCapacity(maxOut)}</span>
                  </div>
                )}
                {inputTypes && inputTypes.length > 0 && (
                  <div className="dsh-model-meta-item">
                    <span className="dsh-model-field-label">{t('models.library.inputTypes')}</span>
                    <span className="dsh-model-meta-tags">
                      {inputTypes.includes('text') && (
                        <span className="dsh-meta-tag">{t('models.library.inputText')}</span>
                      )}
                      {inputTypes.includes('image') && (
                        <span className="dsh-meta-tag">{t('models.library.inputImage')}</span>
                      )}
                    </span>
                  </div>
                )}
              </div>
            )}

            {route?.reasoningKeys?.length ? (
              <div className="dsh-model-reasoning">
                <ModelReasoningEfforts
                  route={route}
                  value={model.reasoningEfforts}
                  onChange={(next) => onChange({ ...model, reasoningEfforts: next })}
                />
                {reasoningFailure.reason}
              </div>
            ) : null}

            {assignedList && assignedList.length > 0 && (
              <div className="dsh-model-usage-detail">
                <span className="dsh-model-field-label">{t('models.library.assignedAgents')}</span>
                <p className="dsh-field-hint">
                  {assignedList
                    .map((item) => t('models.usageItemDetail', { name: item.name, count: item.employeeCount }))
                    .join(locale === 'zh-CN' ? '、' : ', ')}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
