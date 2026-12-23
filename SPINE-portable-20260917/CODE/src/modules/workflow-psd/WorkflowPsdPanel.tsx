import { useEffect, useMemo, useRef, useState } from 'react';
import { composeWorkflowPsdLayers } from './compose.ts';
import type { WorkflowPsdCatalog, WorkflowPsdComposition, WorkflowPsdDocument, WorkflowPsdReferenceMetadata } from './contracts.ts';
import { loadWorkflowPsdCatalog, loadWorkflowPsdDocument, loadWorkflowPsdLayer } from './data.ts';
import './WorkflowPsdPanel.css';

export type WorkflowPsdPanelProps = {
  templateId?: string;
  onReference: (blob: Blob, metadata: WorkflowPsdReferenceMetadata) => Promise<void>;
};

export function WorkflowPsdPanel({ templateId, onReference }: WorkflowPsdPanelProps) {
  const [catalog, setCatalog] = useState<WorkflowPsdCatalog | null>(null);
  const [templateChoice, setTemplateChoice] = useState(templateId ?? '');
  const [documentId, setDocumentId] = useState('');
  const [document, setDocument] = useState<WorkflowPsdDocument | null>(null);
  const [selectedLayerIds, setSelectedLayerIds] = useState<string[]>([]);
  const [composition, setComposition] = useState<WorkflowPsdComposition | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'composing' | 'saving' | 'saved' | 'error'>('loading');
  const [message, setMessage] = useState('正在读取实际PSD层…');
  const catalogEpoch = useRef(0);
  const documentEpoch = useRef(0);
  const compositionEpoch = useRef(0);
  const adoptionEpoch = useRef(0);
  const selectionIdentityRef = useRef('');

  useEffect(() => {
    const request = ++catalogEpoch.current;
    const controller = new AbortController();
    documentEpoch.current += 1;
    compositionEpoch.current += 1;
    adoptionEpoch.current += 1;
    setStatus('loading');
    setDocument(null);
    setSelectedLayerIds([]);
    setComposition(null);
    loadWorkflowPsdCatalog(controller.signal).then((next) => {
      if (controller.signal.aborted || catalogEpoch.current !== request) return;
      setCatalog(next);
      const requested = templateId && next.templates.some((entry) => entry.templateId === templateId) ? templateId : '';
      const fallback = templateId ? '' : next.templates.find((entry) => entry.status === 'ready' && entry.documents.length > 0)?.templateId ?? '';
      setTemplateChoice(requested || fallback);
      setStatus('ready');
      setMessage(requested || fallback ? '请选择同一PSD文档中的一个或多个实际图层。' : '当前模板资产没有可用PSD层；可改用上传、角色可见武器或描述。');
    }).catch((error) => {
      if (controller.signal.aborted || catalogEpoch.current !== request) return;
      setStatus('error');
      setMessage(error instanceof Error ? error.message : String(error));
    });
    return () => { controller.abort(); if (catalogEpoch.current === request) catalogEpoch.current += 1; };
  }, [templateId]);

  const selectedTemplate = useMemo(
    () => catalog?.templates.find((entry) => entry.templateId === templateChoice) ?? null,
    [catalog, templateChoice],
  );

  useEffect(() => {
    documentEpoch.current += 1;
    compositionEpoch.current += 1;
    adoptionEpoch.current += 1;
    const firstDocument = selectedTemplate?.documents[0]?.documentId ?? '';
    setDocumentId(firstDocument);
    setDocument(null);
    setSelectedLayerIds([]);
    setComposition(null);
    if (selectedTemplate && selectedTemplate.status !== 'ready') {
      setMessage('这个模板没有可用PSD层；可改用上传、角色可见武器或描述。');
    }
  }, [selectedTemplate]);

  const selectedDocumentSummary = selectedTemplate?.documents.find((entry) => entry.documentId === documentId) ?? null;

  useEffect(() => {
    if (!selectedDocumentSummary) return;
    const request = ++documentEpoch.current;
    const controller = new AbortController();
    compositionEpoch.current += 1;
    adoptionEpoch.current += 1;
    setDocument(null);
    setSelectedLayerIds([]);
    setComposition(null);
    setStatus('loading');
    setMessage('正在读取PSD文档层索引…');
    loadWorkflowPsdDocument(selectedDocumentSummary, controller.signal).then((next) => {
      if (controller.signal.aborted || documentEpoch.current !== request) return;
      setDocument(next);
      setSelectedLayerIds([]);
      setComposition(null);
      setStatus('ready');
      setMessage(`已读取 ${next.layers.length} 个实际RGBA图层。选择后按 ${next.document.width}×${next.document.height} 原画布预览。`);
    }).catch((error) => {
      if (controller.signal.aborted || documentEpoch.current !== request) return;
      setDocument(null);
      setStatus('error');
      setMessage(error instanceof Error ? error.message : String(error));
    });
    return () => { controller.abort(); if (documentEpoch.current === request) documentEpoch.current += 1; };
  }, [selectedDocumentSummary]);

  const selectedLayers = useMemo(() => {
    if (!document) return [];
    const selected = new Set(selectedLayerIds);
    return document.layers.filter((layer) => selected.has(layer.layerId));
  }, [document, selectedLayerIds]);

  const selectionIdentity = useMemo(() => document ? [
    document.document.templateId,
    document.document.documentId,
    document.document.sourceHash,
    ...selectedLayers.map((layer) => `${layer.layerId}:${layer.rgbaHash}`),
  ].join('\u001f') : '', [document, selectedLayers]);
  selectionIdentityRef.current = selectionIdentity;

  const currentComposition = useMemo(() => {
    if (!composition) return null;
    const metadata = composition.metadata;
    const identity = [
      metadata.templateId,
      metadata.documentId,
      metadata.documentSourceHash,
      ...metadata.selectedLayers.map((layer) => `${layer.layerId}:${layer.rgbaHash}`),
    ].join('\u001f');
    return identity === selectionIdentity ? composition : null;
  }, [composition, selectionIdentity]);

  useEffect(() => {
    const request = ++compositionEpoch.current;
    adoptionEpoch.current += 1;
    setComposition(null);
    if (!document || selectedLayers.length === 0) {
      if (document) {
        setStatus('ready');
        setMessage(`已读取 ${document.layers.length} 个实际RGBA图层。请选择一个或多个图层。`);
      }
      return;
    }
    const controller = new AbortController();
    const identity = selectionIdentity;
    setStatus('composing');
    setMessage('正在本地按原坐标和层序合成预览…');
    Promise.all(selectedLayers.map(async (layer) => [layer.layerId, await loadWorkflowPsdLayer(layer, controller.signal)] as const)).then((loaded) => {
      if (controller.signal.aborted || compositionEpoch.current !== request || selectionIdentityRef.current !== identity) return;
      const next = composeWorkflowPsdLayers(document, selectedLayers, new Map(loaded));
      setComposition(next);
      setStatus('ready');
      setMessage(`预览使用原画布和 ${selectedLayers.length} 个已渲染RGBA层；未再次应用PSD alphaMask或opacity。`);
    }).catch((error) => {
      if (controller.signal.aborted || compositionEpoch.current !== request || selectionIdentityRef.current !== identity) return;
      setComposition(null);
      setStatus('error');
      setMessage(error instanceof Error ? error.message : String(error));
    });
    return () => { controller.abort(); if (compositionEpoch.current === request) compositionEpoch.current += 1; };
  }, [document, selectedLayers, selectionIdentity]);

  useEffect(() => {
    if (!currentComposition) { setPreviewUrl(null); return; }
    const url = URL.createObjectURL(currentComposition.blob);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [currentComposition]);

  const toggleLayer = (layerId: string) => {
    if (status === 'saving') return;
    compositionEpoch.current += 1;
    adoptionEpoch.current += 1;
    setComposition(null);
    setSelectedLayerIds((current) => current.includes(layerId) ? current.filter((id) => id !== layerId) : [...current, layerId]);
  };

  const adopt = async () => {
    if (!currentComposition || status !== 'ready') return;
    const frozen = currentComposition;
    const identity = selectionIdentity;
    const request = ++adoptionEpoch.current;
    setStatus('saving');
    setMessage('正在采用当前武器参考…');
    try {
      await onReference(frozen.blob, frozen.metadata);
      if (adoptionEpoch.current !== request || selectionIdentityRef.current !== identity) return;
      setStatus('saved');
      setMessage('已采用当前实际合成图；后续保存由工作流负责。');
    } catch (error) {
      if (adoptionEpoch.current !== request || selectionIdentityRef.current !== identity) return;
      setStatus('error');
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };

  return <section className="workflow-psd" aria-label="PSD武器参考" data-status={status}>
    <header className="workflow-psd__header">
      <div><span className="workflow-psd__eyebrow">实际PSD层</span><h3>选择武器参考</h3></div>
      {document && <span className="workflow-psd__canvas-size">原画布 {document.document.width}×{document.document.height}</span>}
    </header>

    <div className="workflow-psd__selectors">
      <label>模板
        <select value={templateChoice} disabled={Boolean(templateId) || status === 'saving'} onChange={(event) => {
          documentEpoch.current += 1;
          compositionEpoch.current += 1;
          adoptionEpoch.current += 1;
          setDocument(null);
          setSelectedLayerIds([]);
          setComposition(null);
          setTemplateChoice(event.target.value);
        }}>
          {!catalog?.templates.length && <option value="">无可用模板</option>}
          {catalog?.templates.map((entry) => <option value={entry.templateId} key={entry.templateId}>{entry.templateId}{entry.status === 'ready' ? '' : '（无PSD层）'}</option>)}
        </select>
      </label>
      <label>PSD文档
        <select value={documentId} disabled={!selectedTemplate?.documents.length || status === 'saving'} onChange={(event) => {
          documentEpoch.current += 1;
          compositionEpoch.current += 1;
          adoptionEpoch.current += 1;
          setDocumentId(event.target.value);
          setDocument(null);
          setSelectedLayerIds([]);
          setComposition(null);
        }}>
          {!selectedTemplate?.documents.length && <option value="">无可用文档</option>}
          {selectedTemplate?.documents.map((entry) => <option value={entry.documentId} key={entry.documentId}>{entry.relativePath} · {entry.layerCount}层</option>)}
        </select>
      </label>
    </div>

    <div className="workflow-psd__workspace">
      <div className="workflow-psd__layers" role="group" aria-label="PSD图层">
        {document?.layers.map((layer) => <label className={`workflow-psd__layer ${selectedLayerIds.includes(layer.layerId) ? 'is-selected' : ''}`} key={layer.layerId}>
          <input type="checkbox" checked={selectedLayerIds.includes(layer.layerId)} disabled={status === 'saving'} onChange={() => toggleLayer(layer.layerId)} />
          <span className="workflow-psd__thumb"><img src={layer.rgba.url} alt={`${layer.name} 图层`} /></span>
          <span className="workflow-psd__layer-copy"><strong>{layer.name || '未命名层'}</strong><small>层 {layer.traversalIndex} · ({layer.bounds.x}, {layer.bounds.y}) {layer.bounds.width}×{layer.bounds.height}</small></span>
        </label>)}
        {document && document.layers.length === 0 && <p className="workflow-psd__empty">此PSD没有可用的实际像素层。</p>}
        {!document && status !== 'loading' && <p className="workflow-psd__empty">当前没有可选择的PSD层。可改用上传、角色可见武器或描述。</p>}
      </div>

      <div className="workflow-psd__preview">
        <div className="workflow-psd__checker">
          {previewUrl ? <img src={previewUrl} alt="按PSD原画布位置合成的武器参考" /> : <p>{selectedLayers.length ? '正在合成…' : '选择一个或多个同文档图层后显示原位置预览'}</p>}
        </div>
        <p className="workflow-psd__selection">已选 {selectedLayers.length} 层{document ? ` · ${document.document.relativePath}` : ''}</p>
        <button type="button" className="workflow-psd__adopt" disabled={!currentComposition || status !== 'ready'} onClick={() => void adopt()}>采用武器参考</button>
      </div>
    </div>
    <p className="workflow-psd__status" role={status === 'error' ? 'alert' : 'status'}>{message}</p>
  </section>;
}
