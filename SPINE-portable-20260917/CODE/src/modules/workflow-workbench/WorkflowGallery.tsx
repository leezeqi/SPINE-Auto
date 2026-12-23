import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, FolderOpen, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import type { ImageRecord } from '../role-production-workbench/projectDb';
import type {
  WorkflowCollection,
  WorkflowCollectionCounts,
  WorkflowGalleryItem,
  WorkflowGalleryOwner,
  WorkflowImageQuery,
  WorkflowImageSort,
} from '../role-production-workbench/workflowContracts';
import {
  getWorkflowView,
  listWorkflowGalleryOwners,
  listWorkflowImagesPage,
  saveWorkflowViewQuery,
  setWorkflowImageLifecycle,
  setWorkflowSelection,
} from '../role-production-workbench/workflowRepository';
import { ImageTile, Empty, errorText, Modal } from './ui';
import './workflow-gallery.css';

export const collections: [WorkflowCollection | 'all', string][] = [
  ['all', '全部结果'],
  ['character-skins', '角色皮肤'],
  ['export', 'EXPORT'],
  ['components', '角色组件'],
];
const kindNames: Record<string, string> = {
  character: '完整角色',
  'character-slice': '拆分整图',
  weapon: '独立武器',
  'export-components': 'EXPORT整图',
  'component-output': '单件组件',
  'whole-image-version': '编辑版本',
  'three-view': '历史图片',
};
const sortNames: [WorkflowImageSort, string][] = [
  ['created-desc', '最新创建'],
  ['created-asc', '最早创建'],
  ['name-asc', '名称 A–Z'],
  ['name-desc', '名称 Z–A'],
];
const emptyCounts = (): WorkflowCollectionCounts => ({
  all: 0,
  'character-skins': 0,
  export: 0,
  components: 0,
});

function dateBoundary(value: string, end = false): number | undefined {
  if (!value) return undefined;
  const timestamp = new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}`).getTime();
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function isCollection(value: unknown): value is WorkflowCollection | 'all' {
  return collections.some(([collection]) => collection === value);
}

function isSort(value: unknown): value is WorkflowImageSort {
  return sortNames.some(([sort]) => sort === value);
}

export function WorkflowGallery({
  projectId,
  refresh,
  onOpen,
  onImport,
  onExport,
  recycled = false,
  initialCollection,
  projectCollectionsOnly = false,
  title,
  onCollectionChange,
}: {
  projectId?: string;
  refresh: number;
  onOpen: (image: ImageRecord) => void;
  onImport?: () => void;
  onExport: (ids: string[]) => Promise<void>;
  recycled?: boolean;
  initialCollection?: WorkflowCollection | 'all';
  projectCollectionsOnly?: boolean;
  title?: string;
  onCollectionChange?: (collection: WorkflowCollection | 'all') => void;
}) {
  // An entry tab is applied once; later tab navigation must preserve the current filters.
  const [entryCollection] = useState(initialCollection);
  const previousEntryCollection = useRef(initialCollection);
  const defaultCollection = projectCollectionsOnly ? 'character-skins' : 'all';
  const [collection, setCollection] = useState<WorkflowCollection | 'all'>(entryCollection ?? defaultCollection);
  const [kind, setKind] = useState<WorkflowImageQuery['kind']>('all');
  const [search, setSearch] = useState('');
  const [workflowFilter, setWorkflowFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [sort, setSort] = useState<WorkflowImageSort>('created-desc');
  const [items, setItems] = useState<WorkflowGalleryItem[]>([]);
  const [owners, setOwners] = useState<WorkflowGalleryOwner[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [nextCursor, setNextCursor] = useState<WorkflowImageQuery['cursor']>(null);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<WorkflowCollectionCounts>(emptyCounts);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [onlySelected, setOnlySelected] = useState(false);
  const [confirmTrash, setConfirmTrash] = useState(false);
  const [revision, setRevision] = useState(0);
  const viewId = `${projectId ? `workflow:${projectId}` : 'global'}${recycled ? ':recycle' : ''}`;
  const hydrationKey = `${viewId}|${entryCollection ?? 'restore'}|${projectCollectionsOnly}`;
  const loadEpoch = useRef(0);
  const [hydrated, setHydrated] = useState('');
  useEffect(() => {
    if (initialCollection === previousEntryCollection.current) return;
    previousEntryCollection.current = initialCollection;
    if (initialCollection !== undefined) {
      setCollection(projectCollectionsOnly && initialCollection === 'all' ? 'character-skins' : initialCollection);
      setOnlySelected(false);
    }
  }, [initialCollection, projectCollectionsOnly]);
  const fromTimestamp = dateBoundary(fromDate);
  const toTimestamp = dateBoundary(toDate, true);
  const invalidDateRange = fromTimestamp !== undefined && toTimestamp !== undefined && fromTimestamp > toTimestamp;
  const query = useMemo<WorkflowImageQuery>(() => ({
    projectId: projectId ?? (onlySelected ? undefined : workflowFilter || undefined),
    collection: onlySelected ? 'all' : collection,
    kind: onlySelected ? 'all' : kind,
    search: onlySelected ? '' : search,
    lifecycle: recycled ? 'trashed' : 'active',
    fromDate: onlySelected ? undefined : fromTimestamp,
    toDate: onlySelected ? undefined : toTimestamp,
    sort,
    selectedImageIds: onlySelected ? selected : undefined,
    limit: 30,
  }), [projectId, workflowFilter, collection, kind, search, recycled, fromTimestamp, toTimestamp, sort, onlySelected, selected]);

  useEffect(() => {
    let active = true;
    setHydrated('');
    void getWorkflowView(viewId).then((view) => {
      if (!active) return;
      const explicitCollection = entryCollection !== undefined && entryCollection !== view.query.collection;
      setSelected(view.selectedImageIds);
      const restoredCollection = entryCollection ?? view.query.collection;
      setCollection(isCollection(restoredCollection) && !(projectCollectionsOnly && restoredCollection === 'all') ? restoredCollection : defaultCollection);
      setKind(explicitCollection ? 'all' : (view.query.kind as WorkflowImageQuery['kind']) || 'all');
      setSearch(explicitCollection ? '' : String(view.query.search || ''));
      setWorkflowFilter(explicitCollection ? '' : String(view.query.workflowFilter || ''));
      setFromDate(explicitCollection ? '' : String(view.query.fromDate || ''));
      setToDate(explicitCollection ? '' : String(view.query.toDate || ''));
      setSort(isSort(view.query.sort) ? view.query.sort : 'created-desc');
      setOnlySelected(explicitCollection ? false : view.query.onlySelected === true);
      setHydrated(hydrationKey);
    }).catch((cause) => {
      if (active) setError(errorText(cause));
    });
    return () => { active = false; };
  }, [viewId, entryCollection, hydrationKey, projectCollectionsOnly, defaultCollection]);

  useEffect(() => {
    if (projectId) {
      setOwners([]);
      return;
    }
    let active = true;
    void listWorkflowGalleryOwners().then((next) => {
      if (active) setOwners(next);
    }).catch((cause) => {
      if (active) setError(errorText(cause));
    });
    return () => { active = false; };
  }, [projectId, refresh, revision]);

  useEffect(() => {
    if (hydrated !== hydrationKey) return;
    if (invalidDateRange) {
      setItems([]);
      setCounts(emptyCounts());
      setTotal(0);
      setNextCursor(null);
      setLoading(false);
      setError('开始日期不能晚于结束日期。');
      return;
    }
    let active = true;
    const current = ++loadEpoch.current;
    setLoading(true);
    setError('');
    setNextCursor(null);
    void listWorkflowImagesPage(query).then((result) => {
      if (active && current === loadEpoch.current) {
        setItems(result.items);
        setNextCursor(result.nextCursor);
        setTotal(result.total);
        setCounts(result.counts);
      }
    }).catch((cause) => {
      if (active && current === loadEpoch.current) setError(errorText(cause));
    }).finally(() => {
      if (active && current === loadEpoch.current) setLoading(false);
    });
    return () => { active = false; };
  }, [query, refresh, revision, hydrated, hydrationKey, invalidDateRange]);

  useEffect(() => {
    if (hydrated !== hydrationKey) return;
    void saveWorkflowViewQuery(viewId, {
      collection,
      kind,
      search,
      workflowFilter,
      fromDate,
      toDate,
      sort,
      onlySelected,
    }).catch((cause) => setError(errorText(cause)));
  }, [viewId, hydrated, hydrationKey, collection, kind, search, workflowFilter, fromDate, toDate, sort, onlySelected]);

  async function choose(ids: string[], value: boolean) {
    try {
      const view = await setWorkflowSelection(viewId, ids, value, recycled ? 'trashed' : 'active');
      setSelected(view.selectedImageIds);
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function more() {
    const current = loadEpoch.current;
    setLoading(true);
    try {
      const result = await listWorkflowImagesPage({ ...query, cursor: nextCursor });
      if (current === loadEpoch.current) {
        setItems((existing) => {
          const merged = new Map(existing.map(item => [item.image.imageId, item]));
          result.items.forEach(item => merged.set(item.image.imageId, item));
          return [...merged.values()];
        });
        setNextCursor(result.nextCursor);
        setTotal(result.total);
        setCounts(result.counts);
      }
    } catch (cause) {
      if (current === loadEpoch.current) setError(errorText(cause));
    } finally {
      if (current === loadEpoch.current) setLoading(false);
    }
  }

  async function lifecycle() {
    setBusy(true);
    setError('');
    try {
      await setWorkflowImageLifecycle(selected, recycled ? 'active' : 'trashed');
      await choose(selected, false);
      setConfirmTrash(false);
      setRevision(current => current + 1);
      window.dispatchEvent(new Event('spine-workflow-updated'));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const shownSelected = items.filter(item => selected.includes(item.image.imageId)).length;
  const clearOnlySelected = () => setOnlySelected(false);
  return (
    <section className="wf-gallery" data-workflow-gallery>
      <header className="wf-view-heading">
        <div>
          <h1 title={title}>{title ?? (recycled ? '素材回收区' : projectId ? '本工作流全部结果' : '素材库')}</h1>
          <span>{total} 张结果 · 已加载 {items.length}</span>
        </div>
        {onImport && <button className="wf-primary" onClick={onImport}><Plus size={16} />导入结果</button>}
      </header>
      <div className="wf-gallery-filters">
        <div className="wf-tabs" aria-label="结果集合">
          {collections.filter(([id]) => !projectCollectionsOnly || id !== 'all').map(([id, name]) => (
            <button key={id} aria-pressed={!onlySelected && collection === id} onClick={() => { setCollection(id); clearOnlySelected(); onCollectionChange?.(id); }}>
              <span>{name}</span><strong>{counts[id]}</strong>
            </button>
          ))}
        </div>
        <label className="wf-search">
          <Search size={16} />
          <input aria-label="搜索素材" placeholder="搜索图片名称" value={search} onChange={event => { setSearch(event.target.value); clearOnlySelected(); }} />
        </label>
        <select aria-label="素材类型" value={kind} onChange={event => { setKind(event.target.value as WorkflowImageQuery['kind']); clearOnlySelected(); }}>
          <option value="all">所有类型</option>
          {Object.entries(kindNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
        <select aria-label="素材排序" value={sort} onChange={event => setSort(event.target.value as WorkflowImageSort)}>
          {sortNames.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
        {!projectId && (
          <select aria-label="来源工作流" value={workflowFilter} onChange={event => { setWorkflowFilter(event.target.value); clearOnlySelected(); }}>
            <option value="">所有工作流</option>
            {owners.map(owner => <option key={owner.projectId} value={owner.projectId}>{owner.name}{owner.lifecycle === 'trashed' ? '（已回收）' : ''}</option>)}
          </select>
        )}
        <label className="wf-date-filter"><span>从</span><input aria-label="创建日期从" type="date" value={fromDate} onChange={event => { setFromDate(event.target.value); clearOnlySelected(); }} /></label>
        <label className="wf-date-filter"><span>到</span><input aria-label="创建日期到" type="date" value={toDate} onChange={event => { setToDate(event.target.value); clearOnlySelected(); }} /></label>
        <small className="wf-gallery-scope">
          {onlySelected ? '当前显示全部已选项，包含其它筛选中隐藏的项。' : '页签计数按当前工作流、类型、名称和创建日期筛选统计。'}
        </small>
      </div>
      {error && <p className="wf-error" role="alert">{error}</p>}
      <div className="wf-gallery-scroll">
        <div className="wf-asset-grid">
          {items.map(({ image, owner, readable }) => (
            <article
              className={`wf-asset-card ${selected.includes(image.imageId) ? 'is-selected' : ''} ${readable ? '' : 'is-unreadable'}`}
              key={image.imageId}
              data-image-id={image.imageId}
              data-readable={readable ? 'true' : 'false'}
            >
              <div className="wf-card-image">
                <button className="wf-open-image" onClick={() => onOpen(image)} aria-label={`查看 ${image.fileName}`}><ImageTile image={image} /></button>
                <label className="wf-image-check"><input type="checkbox" aria-label={`选择 ${image.fileName}`} checked={selected.includes(image.imageId)} onChange={event => void choose([image.imageId], event.target.checked)} /></label>
                <span className="wf-badge">{kindNames[image.kind] || image.kind}</span>
              </div>
              <div className="wf-card-copy">
                <strong title={image.fileName}>{image.displayName || image.fileName}</strong>
                <small>{image.width || image.originalWidth} × {image.height || image.originalHeight}</small>
                <small className="wf-asset-source" title={owner?.name}>来源：{owner?.name ?? '所属工作流不可用'}</small>
                <div className="wf-asset-states">
                  {owner?.lifecycle === 'trashed' && <span><RotateCcw size={12} />所属工作流已回收</span>}
                  {!owner && <span><AlertTriangle size={12} />owner 记录缺失</span>}
                  {!readable && <span className="is-warning"><AlertTriangle size={12} />实际文件不可读</span>}
                </div>
                <button onClick={() => onOpen(image)}><FolderOpen size={14} />查看与操作</button>
              </div>
            </article>
          ))}
        </div>
        {!items.length && <Empty title={loading ? '正在读取结果…' : onlySelected ? '没有已选图片' : '这里还没有图片'}>{!loading && <p>{recycled ? '移入回收区的素材会显示在这里。' : onlySelected ? '返回当前标签后可以继续选择。' : projectCollectionsOnly ? '本项目在当前标签和筛选下没有结果，可切换标签或调整筛选。' : '生成或导入后的真实图片会显示在这里。'}</p>}</Empty>}
        {nextCursor && <button className="wf-load-more" disabled={loading} onClick={() => void more()}>{loading ? '读取中…' : `加载下一页 · ${items.length}/${total}`}</button>}
      </div>
      <footer className="wf-selection">
        <label><input type="checkbox" checked={items.length > 0 && items.every(item => selected.includes(item.image.imageId))} onChange={event => void choose(items.map(item => item.image.imageId), event.target.checked)} />选中已加载</label>
        <span>已选 {selected.length} 项{selected.length > shownSelected ? `，其中 ${selected.length - shownSelected} 项未在当前列表显示` : ''}</span>
        <button aria-pressed={onlySelected} disabled={!selected.length && !onlySelected} onClick={() => setOnlySelected(value => !value)}>{onlySelected ? projectCollectionsOnly ? '返回当前标签' : '返回全部结果' : '查看所选'}</button>
        <div className="wf-spacer" />
        <button disabled={!selected.length || busy} onClick={() => { setBusy(true); void onExport(selected).catch(cause => setError(errorText(cause))).finally(() => setBusy(false)); }}><Download size={16} />导出所选</button>
        <button disabled={!selected.length || busy} onClick={() => recycled ? void lifecycle() : setConfirmTrash(true)}>{recycled ? <RotateCcw size={16} /> : <Trash2 size={16} />}{recycled ? '恢复所选' : '移入回收区'}</button>
      </footer>
      {confirmTrash && <Modal title={`移入回收区 · ${selected.length} 张图片`} onClose={() => !busy && setConfirmTrash(false)}><p>所选图片将从正常列表移出，可在回收区恢复。未选择的下游组件与源像素仍保留。</p><div className="wf-actions"><button disabled={busy} onClick={() => setConfirmTrash(false)}>取消</button><button disabled={busy} className="wf-primary" onClick={() => void lifecycle()}>移入回收区</button></div></Modal>}
    </section>
  );
}
