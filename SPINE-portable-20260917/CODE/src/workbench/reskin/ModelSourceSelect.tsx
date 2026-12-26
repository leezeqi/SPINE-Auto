import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import {
  ApiSettingsStore,
  groupModelChoicesBySource,
  readLocalProviderFingerprints,
  resolveSourceIdentity,
  type ChannelVisualKind,
  type GroupedSourceChoices,
  type ProviderCardState,
  type SourceIdentityMeta,
} from '../../domain/api-settings';
import type { HostGenerationModelChoice } from '../../modules/component-editor/generationModelChoices';
import type { VlmModelChoice } from '../../modules/reskin/vlmClient';
import { fetchIdrawStatus, subscribeIdrawChanged } from '../api-settings/idrawClient';

/**
 * Local-only hook reading provider metadata so model selectors can group
 * options by channel and show clear model + channel attribution.
 */
export function useLiveSourceIdentityContext() {
  const readLocalStore = useCallback(() => {
    try {
      const state = new ApiSettingsStore().load();
      return {
        providers: state.providers,
        fingerprints: readLocalProviderFingerprints(state.providers.map((p) => p.id)),
      };
    } catch {
      return { providers: [] as ProviderCardState[], fingerprints: {} as Record<string, string> };
    }
  }, []);

  const [localSnapshot, setLocalSnapshot] = useState(readLocalStore);
  const [idrawAccountLabel, setIdrawAccountLabel] = useState('');

  const refreshIdrawLabel = useCallback(async () => {
    const status = await fetchIdrawStatus().catch(() => null);
    if (!status?.loggedIn) {
      setIdrawAccountLabel('');
      return;
    }
    const label =
      status.name && status.account && status.name !== status.account
        ? `${status.name} (${status.account})`
        : status.name || status.account || '';
    setIdrawAccountLabel(label);
  }, []);

  useEffect(() => {
    const reload = () => setLocalSnapshot(readLocalStore());
    window.addEventListener('spine:api-settings-changed', reload);
    window.addEventListener('gct:api-settings-changed', reload);
    window.addEventListener('storage', reload);
    void refreshIdrawLabel();
    const unsubIdraw = subscribeIdrawChanged((next) => {
      if (next) {
        if (!next.loggedIn) setIdrawAccountLabel('');
        else {
          const label =
            next.name && next.account && next.name !== next.account
              ? `${next.name} (${next.account})`
              : next.name || next.account || '';
          setIdrawAccountLabel(label);
        }
      } else {
        void refreshIdrawLabel();
      }
    });
    return () => {
      window.removeEventListener('spine:api-settings-changed', reload);
      window.removeEventListener('gct:api-settings-changed', reload);
      window.removeEventListener('storage', reload);
      unsubIdraw();
    };
  }, [readLocalStore, refreshIdrawLabel]);

  const providersById = useMemo(
    () => new Map(localSnapshot.providers.map((p) => [p.id, p])),
    [localSnapshot.providers],
  );

  return {
    providersById,
    fingerprints: localSnapshot.fingerprints,
    idrawAccountLabel,
  };
}

export function SourceAttributionPill({
  identity,
  onClick,
}: {
  identity: SourceIdentityMeta | null;
  onClick?: () => void;
}) {
  if (!identity) return null;
  const content = <span className="rs-source-pill-name">{identity.alias}</span>;
  if (onClick) {
    return (
      <button
        type="button"
        className={`rs-source-pill is-${identity.kind} is-clickable`}
        title={`${identity.alias}（点击管理通道与模型）`}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }
  return (
    <span className={`rs-source-pill is-${identity.kind}`} title={identity.alias}>
      {content}
    </span>
  );
}

export function ModelSourceDropdown<T>({
  groups,
  selectedValue,
  valueOf,
  ariaLabel,
  className = '',
  size = 'md',
  disabled = false,
  emptyText = '暂未选择模型',
  onSelect,
}: {
  groups: readonly GroupedSourceChoices<T>[];
  selectedValue: string;
  valueOf: (choice: T) => string;
  ariaLabel: string;
  className?: string;
  size?: 'md' | 'sm';
  disabled?: boolean;
  emptyText?: string;
  onSelect: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});

  const selectedMeta = useMemo(() => {
    let firstFallback: {
      value: string;
      modelLabel: string;
      channelLabel: string;
      kind: ChannelVisualKind;
    } | null = null;
    for (const group of groups) {
      for (const item of group.items) {
        const val = valueOf(item.choice);
        const entry = {
          value: val,
          modelLabel: item.modelLabel,
          channelLabel: item.channelLabel,
          kind: group.source.kind,
        };
        if (!firstFallback) firstFallback = entry;
        if (val === selectedValue) return entry;
      }
    }
    return firstFallback;
  }, [groups, selectedValue, valueOf]);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const spaceBelow = viewportH - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const flipUp = spaceBelow < 200 && spaceAbove > spaceBelow;
    const width = Math.min(Math.max(rect.width, 236), viewportW - 16);
    const left = Math.max(8, Math.min(rect.left, viewportW - width - 8));
    const maxHeight = Math.max(120, Math.min(320, flipUp ? spaceAbove - 4 : spaceBelow - 4));

    if (flipUp) {
      setMenuStyle({
        position: 'fixed',
        left: `${left}px`,
        bottom: `${viewportH - rect.top + 4}px`,
        width: `${width}px`,
        maxHeight: `${maxHeight}px`,
      });
    } else {
      setMenuStyle({
        position: 'fixed',
        left: `${left}px`,
        top: `${rect.bottom + 4}px`,
        width: `${width}px`,
        maxHeight: `${maxHeight}px`,
      });
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updateMenuPosition();
  }, [open, updateMenuPosition, groups.length]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handleScrollOrResize = (event: Event) => {
      if (event.type === 'scroll' && menuRef.current?.contains(event.target as Node | null)) {
        return;
      }
      updateMenuPosition();
    };

    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [open, updateMenuPosition]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const options = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]');
      options?.[0]?.focus();
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const options = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    if (!options.length) return;
    event.preventDefault();
    const currentIndex = options.indexOf(document.activeElement as HTMLButtonElement);
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    const nextIndex =
      currentIndex < 0
        ? 0
        : (currentIndex + delta + options.length) % options.length;
    options[nextIndex]?.focus();
  };

  const effectiveValue = selectedMeta?.value ?? selectedValue;

  return (
    <div className={`sp-model-dropdown ${className}`.trim()}>
      <select
        className="sr-only"
        aria-label={ariaLabel}
        tabIndex={-1}
        disabled={disabled}
        value={effectiveValue}
        onChange={(event) => onSelect(event.target.value)}
      >
        {groups.length === 0 ? (
          <option value="">{emptyText}</option>
        ) : (
          groups.map((group) => (
            <optgroup key={group.source.providerId} label={group.groupLabel}>
              {group.items.map(({ choice, optionLabel }) => {
                const val = valueOf(choice);
                return (
                  <option key={val} value={val}>
                    {optionLabel}
                  </option>
                );
              })}
            </optgroup>
          ))
        )}
      </select>

      <button
        ref={triggerRef}
        type="button"
        className={`sp-model-select-btn is-${size} ${open ? 'is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled || groups.length === 0}
        title={
          selectedMeta
            ? `${selectedMeta.modelLabel} · ${selectedMeta.channelLabel}`
            : emptyText
        }
        onClick={() => !disabled && groups.length > 0 && setOpen((prev) => !prev)}
        onKeyDown={handleTriggerKeyDown}
      >
        {selectedMeta && groups.length > 0 ? (
          <>
            <span className="sp-model-select-name">{selectedMeta.modelLabel}</span>
            <span className={`sp-model-select-channel is-${selectedMeta.kind}`}>
              {selectedMeta.channelLabel}
            </span>
          </>
        ) : (
          <span className="sp-model-select-empty">{emptyText}</span>
        )}
        <ChevronDown size={14} className="sp-model-select-chevron" aria-hidden="true" />
      </button>

      {open &&
        groups.length > 0 &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            className="sp-model-select-menu"
            role="listbox"
            aria-label={ariaLabel}
            style={menuStyle}
            onKeyDown={handleMenuKeyDown}
          >
            {groups.map((group) => (
              <div key={group.source.providerId} className="sp-model-menu-group">
                <div className="sp-model-menu-header">
                  <span className={`sp-model-menu-dot is-${group.source.kind}`} aria-hidden="true" />
                  <span>{group.groupLabel}</span>
                </div>
                {group.items.map((item) => {
                  const val = valueOf(item.choice);
                  const isSelected = val === effectiveValue;
                  return (
                    <button
                      key={val}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={`sp-model-menu-option ${isSelected ? 'is-selected' : ''}`}
                      onClick={() => {
                        onSelect(val);
                        setOpen(false);
                      }}
                    >
                      <span className="sp-model-menu-check" aria-hidden="true">
                        {isSelected ? <Check size={13} /> : null}
                      </span>
                      <span className="sp-model-menu-label">{item.modelLabel}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

export function GenerationModelSourceSelect({
  models,
  model,
  modelId,
  ariaLabel,
  disabled,
  onPickModel,
  onOpenSettings,
}: {
  models: readonly HostGenerationModelChoice[];
  model: HostGenerationModelChoice | null;
  modelId: string;
  ariaLabel: string;
  disabled?: boolean;
  onPickModel: (id: string) => void;
  onOpenSettings?: () => void;
}) {
  const { providersById, fingerprints, idrawAccountLabel } = useLiveSourceIdentityContext();

  const grouped = useMemo(
    () =>
      groupModelChoicesBySource(models, {
        providersById,
        fingerprints,
        idrawAccountLabel,
      }),
    [models, providersById, fingerprints, idrawAccountLabel],
  );

  const getChoiceId = useCallback((choice: HostGenerationModelChoice) => choice.id, []);

  if (!models.length || !model) {
    return onOpenSettings ? (
      <button type="button" className="rs-quiet" onClick={onOpenSettings}>
        未配置生图模型 · 点击添加
      </button>
    ) : null;
  }

  return (
    <ModelSourceDropdown
      groups={grouped}
      selectedValue={modelId || model.id}
      valueOf={getChoiceId}
      ariaLabel={ariaLabel}
      className="rs-model-dropdown"
      size="md"
      disabled={disabled}
      onSelect={onPickModel}
    />
  );
}

export function VlmModelSourceSelect({
  choices,
  selectedId,
  ariaLabel,
  className = 'rs-vlm-dropdown',
  disabled,
  showSingleTag = true,
  onSelect,
}: {
  choices: readonly VlmModelChoice[];
  selectedId: string;
  ariaLabel: string;
  className?: string;
  disabled?: boolean;
  showSingleTag?: boolean;
  onSelect: (id: string) => void;
}) {
  const { providersById, fingerprints, idrawAccountLabel } = useLiveSourceIdentityContext();

  const grouped = useMemo(
    () =>
      groupModelChoicesBySource(choices, {
        providersById,
        fingerprints,
        idrawAccountLabel,
      }),
    [choices, providersById, fingerprints, idrawAccountLabel],
  );

  const getChoiceId = useCallback((choice: VlmModelChoice) => choice.id, []);

  const current = choices.find((c) => c.id === selectedId) ?? choices[0] ?? null;
  const activeIdentity = useMemo(() => {
    if (!current) return null;
    const prov = providersById.get(current.providerId);
    return resolveSourceIdentity({
      providerId: current.providerId,
      providerName: prov?.name ?? current.providerName,
      providerProfileId: prov?.profileId,
      baseUrl: prov?.baseUrl,
      fingerprints,
      idrawAccountLabel,
    });
  }, [current, providersById, fingerprints, idrawAccountLabel]);

  if (!choices.length || !current) return null;

  if (choices.length === 1) {
    if (!showSingleTag) return null;
    const cleanModel = current.label.split(' · ')[0]?.trim() || current.remoteModelId;
    const channelName = activeIdentity?.alias || current.providerName;
    return (
      <span
        className="rs-vlm-model-tag"
        title={channelName ? `${cleanModel} · ${channelName}` : cleanModel}
      >
        {cleanModel}
        {channelName ? ` · ${channelName}` : ''}
      </span>
    );
  }

  return (
    <ModelSourceDropdown
      groups={grouped}
      selectedValue={current.id}
      valueOf={getChoiceId}
      ariaLabel={ariaLabel}
      className={className}
      size="sm"
      disabled={disabled}
      onSelect={onSelect}
    />
  );
}

/** Extracts the `接口：xxx` segment embedded in `describeGenerationModel`'s `modelTitle`, if present. */
export function extractProviderFromModelTitle(modelTitle?: string): string {
  if (!modelTitle) return '';
  const match = /接口：([^·|]+)/u.exec(modelTitle);
  return match?.[1]?.trim() ?? '';
}
