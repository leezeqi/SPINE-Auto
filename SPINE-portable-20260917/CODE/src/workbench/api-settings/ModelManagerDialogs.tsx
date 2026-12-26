import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  DownloadCloud,
  Plus,
  Search,
  X,
} from 'lucide-react';
import {
  CAPABILITY_SLOT_SPECS,
  CUSTOM_IMAGE_FAMILY_OPTIONS,
  MODEL_CATEGORY_LABELS,
  REASONING_OPERATION_PROFILE_IDS,
  REASONING_OPERATION_PROFILE_LABELS,
  defaultReasoningAuthStrategy,
  findModelCapabilityProfile,
  inferCustomImageFamilyProfile,
  inferReasoningProtocolForProvider,
  looksLikeVisionReasoningCandidate,
  reskinModelIssue,
  resolveSourceIdentity,
  supportsProviderImageExecution,
  type CustomImageFamilyOption,
  type ImageOperationProfileId,
  type ModelCategory,
  type ModelInvocationAuthStrategy,
  type ProviderCardState,
  type ProviderModelIndex,
  type ReasoningOperationProfileId,
  type ToolModelRecord,
} from '../../domain/api-settings';
import { useApiDialogFocusTrap } from './useApiDialogFocusTrap';
import { modelDisplayName } from './workbenchHelpers';

export interface ChecklistModelDialogProps {
  category: Extract<ModelCategory, 'image' | 'reasoning_multimodal'>;
  initialProviderFilter?: string;
  providers: ProviderCardState[];
  modelIndexes: ProviderModelIndex[];
  enabledModels: ToolModelRecord[];
  fingerprints: Readonly<Record<string, string>>;
  pullingProviderIds: Readonly<Record<string, true>>;
  mutationsBlocked: boolean;
  onClose: () => void;
  onRequestAddProvider?: () => void;
  onPullProvider: (provider: ProviderCardState) => void;
  onToggleCatalogModel: (input: {
    providerId: string;
    remoteModelId: string;
    displayName: string;
    enable: boolean;
  }) => void;
  onAddCustomMappedModel: (input: {
    providerId: string;
    remoteModelId: string;
    displayName: string;
    imageOperationProfileId?: ImageOperationProfileId;
    reasoningOperationProfileId?: ReasoningOperationProfileId;
    authStrategy?: ModelInvocationAuthStrategy;
  }) => boolean;
}

export function CapabilityModelManagerDialog({
  category,
  initialProviderFilter = 'all',
  providers,
  modelIndexes,
  enabledModels,
  fingerprints,
  pullingProviderIds,
  mutationsBlocked,
  onClose,
  onRequestAddProvider,
  onPullProvider,
  onToggleCatalogModel,
  onAddCustomMappedModel,
}: ChecklistModelDialogProps) {
  const dialogRef = useApiDialogFocusTrap<HTMLElement>(onClose);
  const [providerFilter, setProviderFilter] = useState<string>(initialProviderFilter || 'all');
  const [search, setSearch] = useState('');
  const [showOtherIndexed, setShowOtherIndexed] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);

  const usableProviders = useMemo(
    () =>
      providers.filter((p) =>
        category === 'image'
          ? p.enabled && supportsProviderImageExecution(p.profileId, p.baseUrl)
          : p.enabled,
      ),
    [providers, category],
  );

  const defaultCustomProviderId =
    (providerFilter !== 'all' && usableProviders.some((p) => p.id === providerFilter)
      ? providerFilter
      : usableProviders[0]?.id) ?? '';
  const [customProviderId, setCustomProviderId] = useState(defaultCustomProviderId);
  const [customRemoteId, setCustomRemoteId] = useState('');
  const [customImageFamily, setCustomImageFamily] = useState<CustomImageFamilyOption['profileId']>(
    'openai.images.edit.v1',
  );
  const [customReasoningProfile, setCustomReasoningProfile] = useState<ReasoningOperationProfileId>(
    'openai.chat-completions.v1',
  );
  const [customAuthStrategy, setCustomAuthStrategy] = useState<ModelInvocationAuthStrategy>('bearer');

  const slotSpec = CAPABILITY_SLOT_SPECS.find((s) => s.category === category)!;
  const recommendedRank = useMemo(() => {
    const map = new Map<string, number>();
    slotSpec.recommendedOrder.forEach((id, idx) => map.set(id.toLowerCase(), idx));
    return map;
  }, [slotSpec]);

  const customProvider =
    usableProviders.find((p) => p.id === customProviderId) ?? usableProviders[0];
  const customProviderIndexedIds = useMemo(() => {
    if (!customProvider) return [];
    return (
      modelIndexes
        .find((idx) => idx.providerId === customProvider.id)
        ?.models.map((m) => m.remoteModelId) ?? []
    );
  }, [customProvider, modelIndexes]);

  const handleCustomRemoteIdChange = (val: string, targetProv = customProvider) => {
    setCustomRemoteId(val);
    const trimmed = val.trim();
    if (category === 'image') {
      setCustomImageFamily(inferCustomImageFamilyProfile(trimmed, targetProv?.profileId));
    } else {
      const nextProf = inferReasoningProtocolForProvider(trimmed, targetProv?.profileId);
      setCustomReasoningProfile(nextProf);
      setCustomAuthStrategy(defaultReasoningAuthStrategy(nextProf, targetProv?.profileId));
    }
  };

  const handleCustomProviderChange = (nextProviderId: string) => {
    setCustomProviderId(nextProviderId);
    const nextProv = usableProviders.find((p) => p.id === nextProviderId);
    if (category === 'image') {
      setCustomImageFamily(inferCustomImageFamilyProfile(customRemoteId, nextProv?.profileId));
    } else {
      const nextProf = inferReasoningProtocolForProvider(customRemoteId, nextProv?.profileId);
      setCustomReasoningProfile(nextProf);
      setCustomAuthStrategy(defaultReasoningAuthStrategy(nextProf, nextProv?.profileId));
    }
  };

  const openCustomWithPrefill = (modelId: string, preferredProviderId?: string) => {
    const nextProv =
      (preferredProviderId && usableProviders.find((p) => p.id === preferredProviderId)) ||
      (providerFilter !== 'all' && usableProviders.find((p) => p.id === providerFilter)) ||
      customProvider ||
      usableProviders[0];
    if (nextProv) setCustomProviderId(nextProv.id);
    handleCustomRemoteIdChange(modelId, nextProv);
    setCustomOpen(true);
  };

  const submitCustomModel = () => {
    const trimmed = customRemoteId.trim();
    if (mutationsBlocked || !customProvider || !trimmed) return;
    const displayName = findModelCapabilityProfile(trimmed)?.displayName ?? trimmed;
    const ok = onAddCustomMappedModel({
      providerId: customProvider.id,
      remoteModelId: trimmed,
      displayName,
      ...(category === 'image'
        ? { imageOperationProfileId: customImageFamily }
        : {
            reasoningOperationProfileId: customReasoningProfile,
            authStrategy: customAuthStrategy,
          }),
    });
    if (ok) {
      setCustomRemoteId('');
      setSearch('');
      setCustomOpen(false);
    }
  };

  const { primaryItems, secondaryItems, unpulledProviders } = useMemo(() => {
    const enabledMap = new Map<string, ToolModelRecord>();
    for (const m of enabledModels) {
      enabledMap.set(`${m.providerId}::${m.remoteModelId.trim().toLowerCase()}`, m);
    }
    const query = search.trim().toLowerCase();
    const primary: Array<{
      key: string;
      provider: ProviderCardState;
      remoteModelId: string;
      displayName: string;
      enabled: boolean;
      recommended: boolean;
      rank: number;
      disabledReason?: string;
    }> = [];
    const secondary: typeof primary = [];
    const unpulled: ProviderCardState[] = [];

    for (const provider of usableProviders) {
      if (providerFilter !== 'all' && provider.id !== providerFilter) continue;
      const index = modelIndexes.find((idx) => idx.providerId === provider.id);
      if (!index || index.models.length === 0) {
        if (provider.apiKeyStored) unpulled.push(provider);
      }
      const seenIds = new Set<string>();
      const rawModels = index?.models ?? [];

      for (const item of rawModels) {
        const lowerId = item.remoteModelId.trim().toLowerCase();
        seenIds.add(lowerId);
        const existing = enabledMap.get(`${provider.id}::${lowerId}`);
        const isEnabled = Boolean(existing?.enabled);
        const friendlyName =
          existing?.displayName ||
          findModelCapabilityProfile(item.remoteModelId)?.displayName ||
          item.displayName ||
          item.remoteModelId;
        const rank = recommendedRank.get(lowerId) ?? 999;
        const recommended = rank < 999;

        if (
          query &&
          !friendlyName.toLowerCase().includes(query) &&
          !lowerId.includes(query) &&
          !provider.name.toLowerCase().includes(query)
        ) {
          continue;
        }

        if (category === 'image') {
          const issue = reskinModelIssue(item.remoteModelId);
          const geminiBlocked =
            provider.profileId === 'gemini' &&
            !lowerId.startsWith('gemini-') &&
            !lowerId.includes('banana');
          if (issue === null && !geminiBlocked) {
            primary.push({
              key: `${provider.id}::${item.remoteModelId}`,
              provider,
              remoteModelId: item.remoteModelId,
              displayName: friendlyName,
              enabled: isEnabled,
              recommended,
              rank,
            });
          } else {
            secondary.push({
              key: `${provider.id}::${item.remoteModelId}`,
              provider,
              remoteModelId: item.remoteModelId,
              displayName: friendlyName,
              enabled: isEnabled,
              recommended: false,
              rank: 999,
              disabledReason: geminiBlocked
                ? 'Gemini 官方接口仅支持 Gemini 系列模型'
                : (issue ?? '未适配换皮'),
            });
          }
        } else {
          const isVisionCandidate =
            recommended || isEnabled || looksLikeVisionReasoningCandidate(item.remoteModelId);
          const row = {
            key: `${provider.id}::${item.remoteModelId}`,
            provider,
            remoteModelId: item.remoteModelId,
            displayName: friendlyName,
            enabled: isEnabled,
            recommended,
            rank,
          };
          if (isVisionCandidate) primary.push(row);
          else secondary.push(row);
        }
      }

      for (const m of enabledModels) {
        if (m.providerId !== provider.id) continue;
        const lowerId = m.remoteModelId.trim().toLowerCase();
        if (seenIds.has(lowerId)) continue;
        const name = modelDisplayName(m);
        if (
          query &&
          !name.toLowerCase().includes(query) &&
          !lowerId.includes(query) &&
          !provider.name.toLowerCase().includes(query)
        ) {
          continue;
        }
        primary.push({
          key: `${provider.id}::${m.remoteModelId}`,
          provider,
          remoteModelId: m.remoteModelId,
          displayName: name,
          enabled: m.enabled,
          recommended: false,
          rank: -1,
        });
      }
    }

    primary.sort(
      (a, b) =>
        Number(b.enabled) - Number(a.enabled) ||
        a.rank - b.rank ||
        a.displayName.localeCompare(b.displayName, 'zh-CN'),
    );
    return { primaryItems: primary, secondaryItems: secondary, unpulledProviders: unpulled };
  }, [
    usableProviders,
    providerFilter,
    modelIndexes,
    enabledModels,
    search,
    category,
    recommendedRank,
  ]);

  const trimmedQuery = search.trim();

  return (
    <div className="api-dialog-backdrop" role="presentation" onClick={onClose}>
      <section
        ref={dialogRef}
        className="api-dialog st-unified-model-dialog"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-label={`添加${MODEL_CATEGORY_LABELS[category]}`}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="st-modal-head">
          <h2>{category === 'image' ? '添加生图模型' : '添加 AI 视觉审稿模型 (VLM)'}</h2>
          <button
            className="st-mini-icon-btn"
            type="button"
            title="关闭"
            aria-label={`关闭${MODEL_CATEGORY_LABELS[category]}添加弹窗`}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>

        <div className="st-modal-body">
          {/* Smart two-in-one search & custom ID input */}
          <label className="st-unified-search">
            <Search size={14} aria-hidden="true" />
            <input
              data-dialog-initial-focus
              aria-label="搜索或输入模型 ID"
              placeholder={
                category === 'image'
                  ? '搜索已同步模型，或直接输入新模型 ID（如 gpt-image-3）…'
                  : '搜索已同步模型，或直接输入新模型 ID（如 gemini-3-pro）…'
              }
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>

          {/* Channel filter pills */}
          {usableProviders.length > 0 && (
            <div className="st-source-filter-pills" role="tablist" aria-label="按通道筛选">
              <button
                type="button"
                className={`st-filter-pill ${providerFilter === 'all' ? 'is-active' : ''}`}
                onClick={() => setProviderFilter('all')}
              >
                全部通道
              </button>
              {usableProviders.map((prov) => {
                const active = providerFilter === prov.id;
                return (
                  <button
                    key={prov.id}
                    type="button"
                    className={`st-filter-pill ${active ? 'is-active' : ''}`}
                    onClick={() => setProviderFilter(prov.id)}
                  >
                    {prov.name}
                  </button>
                );
              })}
            </div>
          )}

          {unpulledProviders.length > 0 && (
            <div className="st-unpulled-banner">
              <span>
                尚未同步远端模型：{unpulledProviders.map((p) => p.name).join('、')}
              </span>
              <div className="st-unpulled-actions">
                {unpulledProviders.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="st-ghost-btn is-compact"
                    disabled={Boolean(pullingProviderIds[p.id]) || mutationsBlocked}
                    onClick={() => onPullProvider(p)}
                  >
                    <DownloadCloud size={13} />
                    <span>
                      {pullingProviderIds[p.id] ? `同步中…` : `同步 ${p.name}`}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Synced catalog checkbox list */}
          <div className="st-catalog-scroll" aria-label="可选模型列表">
            {primaryItems.length > 0 ? (
              primaryItems.map((item) => {
                const idMeta = resolveSourceIdentity({
                  providerId: item.provider.id,
                  providerName: item.provider.name,
                  providerProfileId: item.provider.profileId,
                  baseUrl: item.provider.baseUrl,
                  fingerprints,
                });
                return (
                  <label
                    key={item.key}
                    className={`st-catalog-row ${item.enabled ? 'is-checked' : ''}`}
                  >
                    <div className="st-catalog-row-info">
                      <div className="st-catalog-row-title">
                        <strong>{item.displayName}</strong>
                        {item.recommended && <span className="st-rec-badge">推荐</span>}
                      </div>
                      <div className="st-catalog-row-meta">
                        <span className={`st-source-dot is-${idMeta.kind}`} aria-hidden="true" />
                        <span>
                          {item.provider.name}
                          {idMeta.credentialHint ? ` (${idMeta.credentialHint})` : ''}
                        </span>
                        {item.displayName !== item.remoteModelId && (
                          <>
                            <span aria-hidden="true">·</span>
                            <code>{item.remoteModelId}</code>
                          </>
                        )}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={item.enabled}
                      disabled={mutationsBlocked}
                      onChange={(e) =>
                        onToggleCatalogModel({
                          providerId: item.provider.id,
                          remoteModelId: item.remoteModelId,
                          displayName: item.displayName,
                          enable: e.target.checked,
                        })
                      }
                    />
                  </label>
                );
              })
            ) : !usableProviders.length ? (
              <div className="st-catalog-empty">
                <p>暂未配置可用的外部 API 通道</p>
                {onRequestAddProvider && (
                  <button
                    type="button"
                    className="st-primary-btn"
                    onClick={() => {
                      onClose();
                      onRequestAddProvider();
                    }}
                  >
                    <Plus size={13} />
                    <span>先添加 API 通道</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="st-catalog-empty">
                <p>
                  {trimmedQuery
                    ? `已同步列表中未找到「${trimmedQuery}」`
                    : '当前通道暂无已同步的可选模型'}
                </p>
                {trimmedQuery && (
                  <button
                    type="button"
                    className="st-primary-btn"
                    disabled={mutationsBlocked}
                    onClick={() => openCustomWithPrefill(trimmedQuery)}
                  >
                    <Plus size={13} />
                    <span>直接作为新型号接入 &ldquo;{trimmedQuery}&rdquo;</span>
                  </button>
                )}
              </div>
            )}

            {secondaryItems.length > 0 && (
              <div className="st-secondary-fold">
                <button
                  type="button"
                  className="st-secondary-toggle"
                  onClick={() => setShowOtherIndexed((v) => !v)}
                >
                  <ChevronDown
                    size={13}
                    className={showOtherIndexed ? 'is-open' : ''}
                    aria-hidden="true"
                  />
                  <span>
                    {category === 'image'
                      ? `${showOtherIndexed ? '收起' : '查看'}其余 ${secondaryItems.length} 款不支持换皮的模型`
                      : `${showOtherIndexed ? '收起' : '展开'}其余 ${secondaryItems.length} 款通用模型`}
                  </span>
                </button>

                {showOtherIndexed && (
                  <div className="st-secondary-list">
                    {secondaryItems.slice(0, 120).map((item) => {
                      const idMeta = resolveSourceIdentity({
                        providerId: item.provider.id,
                        providerName: item.provider.name,
                        providerProfileId: item.provider.profileId,
                        baseUrl: item.provider.baseUrl,
                        fingerprints,
                      });
                      if (category === 'image' && item.disabledReason) {
                        return (
                          <div key={item.key} className="st-catalog-row is-incompatible">
                            <div className="st-catalog-row-info">
                              <div className="st-catalog-row-title">
                                <strong>{item.displayName}</strong>
                              </div>
                              <div className="st-catalog-row-meta">
                                <span className={`st-source-dot is-${idMeta.kind}`} />
                                <span>{item.provider.name}</span>
                                <span>·</span>
                                <span className="is-warn-text">{item.disabledReason}</span>
                              </div>
                            </div>
                            <button
                              type="button"
                              className="st-ghost-btn is-compact"
                              onClick={() =>
                                openCustomWithPrefill(item.remoteModelId, item.provider.id)
                              }
                            >
                              手动映射
                            </button>
                          </div>
                        );
                      }
                      return (
                        <label
                          key={item.key}
                          className={`st-catalog-row ${item.enabled ? 'is-checked' : ''}`}
                        >
                          <div className="st-catalog-row-info">
                            <div className="st-catalog-row-title">
                              <strong>{item.displayName}</strong>
                            </div>
                            <div className="st-catalog-row-meta">
                              <span className={`st-source-dot is-${idMeta.kind}`} />
                              <span>
                                {item.provider.name}
                                {idMeta.credentialHint ? ` (${idMeta.credentialHint})` : ''}
                              </span>
                            </div>
                          </div>
                          <input
                            type="checkbox"
                            checked={item.enabled}
                            disabled={mutationsBlocked}
                            onChange={(e) =>
                              onToggleCatalogModel({
                                providerId: item.provider.id,
                                remoteModelId: item.remoteModelId,
                                displayName: item.displayName,
                                enable: e.target.checked,
                              })
                            }
                          />
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Inline Custom Unlisted Model Drawer (replaces the old second tab / second outer button) */}
          {usableProviders.length > 0 && (
            <div className="st-inline-custom-box">
              <button
                type="button"
                className="st-inline-custom-trigger"
                aria-expanded={customOpen}
                onClick={() => setCustomOpen((v) => !v)}
              >
                <span>列表里没有？手动输入未收录的新型号 ID 接入</span>
                {customOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>

              {customOpen && (
                <div className="st-inline-custom-body">
                  <div className="st-inline-custom-selects">
                    <label className="st-mini-field">
                      <span>归属 API 通道</span>
                      <select
                        value={customProvider?.id ?? ''}
                        onChange={(e) => handleCustomProviderChange(e.target.value)}
                      >
                        {usableProviders.map((p) => {
                          const idMeta = resolveSourceIdentity({
                            providerId: p.id,
                            providerName: p.name,
                            providerProfileId: p.profileId,
                            baseUrl: p.baseUrl,
                            fingerprints,
                          });
                          return (
                            <option key={p.id} value={p.id}>
                              {p.name}
                              {idMeta.credentialHint ? ` (${idMeta.credentialHint})` : ''}
                            </option>
                          );
                        })}
                      </select>
                    </label>

                    <label className="st-mini-field">
                      <span>兼容协议模板</span>
                      {category === 'image' ? (
                        <select
                          value={customImageFamily}
                          onChange={(e) =>
                            setCustomImageFamily(
                              e.target.value as CustomImageFamilyOption['profileId'],
                            )
                          }
                        >
                          {CUSTOM_IMAGE_FAMILY_OPTIONS.filter(
                            (opt) =>
                              customProvider?.profileId !== 'gemini' ||
                              opt.profileId === 'gemini.generate-content-image.v1beta',
                          ).map((opt) => (
                            <option key={opt.profileId} value={opt.profileId}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <select
                          value={customReasoningProfile}
                          onChange={(e) => {
                            const prof = e.target.value as ReasoningOperationProfileId;
                            setCustomReasoningProfile(prof);
                            setCustomAuthStrategy(
                              defaultReasoningAuthStrategy(prof, customProvider?.profileId),
                            );
                          }}
                        >
                          {REASONING_OPERATION_PROFILE_IDS.map((prof) => (
                            <option key={prof} value={prof}>
                              {REASONING_OPERATION_PROFILE_LABELS[prof]}
                            </option>
                          ))}
                        </select>
                      )}
                    </label>
                  </div>

                  <div className="st-inline-custom-submit">
                    <input
                      list="st-custom-remote-datalist"
                      value={customRemoteId}
                      onChange={(e) => handleCustomRemoteIdChange(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          submitCustomModel();
                        }
                      }}
                      placeholder={
                        category === 'image'
                          ? '输入远端模型 ID，例如 gpt-image-3'
                          : '输入远端模型 ID，例如 gemini-3-pro'
                      }
                    />
                    <datalist id="st-custom-remote-datalist">
                      {customProviderIndexedIds.slice(0, 300).map((id) => (
                        <option key={id} value={id} />
                      ))}
                    </datalist>
                    <button
                      type="button"
                      className="st-primary-btn"
                      disabled={mutationsBlocked || !customProvider || !customRemoteId.trim()}
                      onClick={submitCustomModel}
                    >
                      直接接入
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="st-modal-foot">
          <span>勾选后立即加入模型列表</span>
          <button type="button" className="st-primary-btn" onClick={onClose}>
            完成
          </button>
        </footer>
      </section>
    </div>
  );
}
