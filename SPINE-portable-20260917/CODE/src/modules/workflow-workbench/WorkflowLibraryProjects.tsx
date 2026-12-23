import { useEffect, useRef, useState } from 'react';
import { ChevronRight, FolderOpen, Search } from 'lucide-react';
import type { WorkflowCard, WorkflowCollection } from '../role-production-workbench/workflowContracts';
import { getWorkflowView, listWorkflowCards, saveWorkflowViewQuery } from '../role-production-workbench/workflowRepository';
import { Empty, ImageTile, errorText } from './ui';
import './workflow-library-projects.css';

const viewId = 'library-projects';
const pageSize = 24;
type Sort = 'updated-desc' | 'created-desc' | 'name-asc';
const collectionNames: [WorkflowCollection, string][] = [
  ['character-skins', '角色皮肤'], ['export', 'EXPORT'], ['components', '角色组件'],
];
const dateText = (value: number) => new Date(value).toLocaleString('zh-CN', { hour12: false });

export function WorkflowLibraryProjects({ refresh, onOpen }: { refresh: number; onOpen: (projectId: string) => void }) {
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>('updated-desc');
  const [page, setPage] = useState(0);
  const [cards, setCards] = useState<WorkflowCard[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const returnTo = useRef<{ projectId: string; scrollTop: number } | null>(null);

  useEffect(() => {
    let active = true;
    void getWorkflowView(viewId).then(({ query }) => {
      if (!active) return;
      setSearch(typeof query.search === 'string' ? query.search : '');
      setSort(['updated-desc', 'created-desc', 'name-asc'].includes(String(query.sort)) ? query.sort as Sort : 'updated-desc');
      setPage(Number.isSafeInteger(query.page) && Number(query.page) >= 0 ? Number(query.page) : 0);
      returnTo.current = { projectId: typeof query.focusedProjectId === 'string' ? query.focusedProjectId : '', scrollTop: Number(query.scrollTop) || 0 };
      setHydrated(true);
    }).catch(cause => { if (active) { setError(errorText(cause)); setLoading(false); } });
    return () => { active = false; };
  }, [retry]);

  useEffect(() => {
    if (!hydrated) return;
    let active = true;
    setLoading(true);
    setError('');
    setCards([]);
    void listWorkflowCards({ lifecycle: 'all', search, sort, offset: page * pageSize, limit: pageSize + 1 }).then(next => {
      if (!active) return;
      if (!next.length && page > 0) { setPage(page - 1); return; }
      setCards(next);
    }).catch(cause => { if (active) setError(errorText(cause)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [hydrated, search, sort, page, refresh, retry]);

  useEffect(() => {
    if (!hydrated) return;
    void saveWorkflowViewQuery(viewId, { search, sort, page }).catch(cause => setError(errorText(cause)));
  }, [hydrated, search, sort, page]);

  useEffect(() => {
    if (loading || !cards.length || !returnTo.current || !scroll.current) return;
    const target = returnTo.current;
    Array.from(scroll.current.querySelectorAll<HTMLButtonElement>('[data-library-project-id]'))
      .find(button => button.dataset.libraryProjectId === target.projectId)?.focus({ preventScroll: true });
    scroll.current.scrollTop = target.scrollTop;
    returnTo.current = null;
  }, [loading, cards]);

  async function open(projectId: string) {
    try {
      await saveWorkflowViewQuery(viewId, { search, sort, page, focusedProjectId: projectId, scrollTop: scroll.current?.scrollTop || 0 });
      onOpen(projectId);
    } catch (cause) { setError(errorText(cause)); }
  }

  return <section className="wf-library-projects" data-workflow-library-projects>
    <header className="wf-view-heading"><div><h1>素材库</h1><span>按项目收纳结果，打开卡片查看角色皮肤、EXPORT 和角色组件。</span></div></header>
    <div className="wf-filter-row">
      <label className="wf-search"><Search size={16} /><input aria-label="搜索项目" placeholder="搜索项目名称" disabled={!hydrated} value={search} onChange={event => { setSearch(event.target.value); setPage(0); returnTo.current = null; }} /></label>
      <select aria-label="项目排序" disabled={!hydrated} value={sort} onChange={event => { setSort(event.target.value as Sort); setPage(0); returnTo.current = null; }}>
        <option value="updated-desc">最近更新</option><option value="created-desc">最新创建</option><option value="name-asc">项目名称 A–Z</option>
      </select>
    </div>
    {error && <p className="wf-error" role="alert">{error} <button onClick={() => setRetry(value => value + 1)}>重新读取</button></p>}
    <div className="wf-library-project-scroll" ref={scroll} aria-busy={loading}>
      <div className="wf-library-project-grid">
        {cards.slice(0, pageSize).map(card => <button type="button" className="wf-library-project-card" key={card.project.projectId} data-library-project-id={card.project.projectId} aria-label={`打开项目素材 ${card.project.name}`} onClick={() => void open(card.project.projectId)}>
          <span className={`wf-library-project-art ${card.thumbnails.length > 1 ? 'has-previews' : ''}`}>
            {card.thumbnails[0] ? <ImageTile image={card.thumbnails[0]} /> : <span className="wf-library-project-empty"><FolderOpen size={36} /><span>尚无素材</span></span>}
            {card.thumbnails.length > 1 && <span className="wf-library-project-previews">{card.thumbnails.slice(1, 3).map(image => <ImageTile key={image.imageId} image={image} />)}</span>}
          </span>
          <span className="wf-library-project-copy">
            <span className="wf-library-project-title"><FolderOpen size={18} /><strong title={card.project.name}>{card.project.name}</strong><ChevronRight size={17} /></span>
            <span className="wf-library-project-meta">{card.project.mode === 'template' ? '模板创作' : '自由创作'}<span>{card.resultCount} 项素材</span></span>
            <span className="wf-library-project-counts">{collectionNames.map(([id, name]) => <span key={id} data-collection={id}><span>{name}</span><strong>{card.counts[id]}</strong></span>)}</span>
            <span className="wf-library-project-updated">更新于 {dateText(card.project.updatedAt)}</span>
            {card.project.lifecycle === 'trashed' && <span className="wf-badge">项目已回收 · 素材保留</span>}
          </span>
        </button>)}
      </div>
      {!cards.length && !error && <Empty title={loading ? '正在读取项目…' : search.trim() ? '没有匹配的项目' : '素材库还没有项目'}>{!loading && <p>{search.trim() ? '换一个项目名称，或清空搜索。' : '在“工作流”中新建项目，生成或导入的结果会收纳到对应卡片。'}</p>}</Empty>}
    </div>
    <footer className="wf-library-project-pagination"><span>第 {page + 1} 页{!loading && ` · 本页 ${Math.min(cards.length, pageSize)} 个项目`}</span><button disabled={loading || page === 0} onClick={() => { setPage(page - 1); returnTo.current = null; }}>上一页</button><button disabled={loading || cards.length <= pageSize} onClick={() => { setPage(page + 1); returnTo.current = null; }}>下一页</button></footer>
  </section>;
}
