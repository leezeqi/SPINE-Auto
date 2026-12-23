import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ImageOff, LoaderCircle, X } from 'lucide-react';
import { useImageBlobUrl } from '../role-production-workbench/imageBlobUrls';
import type { ImageRecord } from '../role-production-workbench/projectDb';

export const errorText = (error: unknown) => {
  const message = error instanceof Error ? error.message : '操作未完成，请重试。';
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : message;
  const friendly: Record<string, string> = {
    WORKSPACE_SESSION_UNAVAILABLE: '本地 Host 会话不可用。请通过完整工作区启动，并在“API 与模型”重新连接。',
    WORKSPACE_HOST_UNAVAILABLE: '本地工作台服务未连接。请运行“重新连接工作台.cmd”，再返回此页重试。',
    HOST_PROVIDER_MODEL_CHOICES_INVALID: '工作台返回的模型清单不完整，请重新读取模型配置。',
    PROVIDER_CREDENTIAL_REQUIRED: '当前供应商尚未连接，请到“API 与模型”检查配置。',
    PROVIDER_MODEL_UNAVAILABLE: '所选模型目前不可用，请重新读取模型配置。',
    PROVIDER_MODEL_VERIFICATION_REQUIRED: '所选模型的生图能力尚未确认，请在“API 与模型”检查。',
    WORKFLOW_GENERATED_CHARACTER_REQUIRED: '请先选择一张实际角色图作为核心。',
    WORKFLOW_TEMPLATE_EXPORT_REQUIRED: '请选择模板 export 目录中的实际 PNG。',
    WORKFLOW_REFERENCE_CAPACITY: '参考图片数量超过所选模型的上限，请调整参考或选择支持更多图片的模型。',
    WORKFLOW_SIZE_UNSUPPORTED: '当前尺寸不受所选模型支持，请选择可用尺寸。',
    WORKFLOW_TRANSPARENCY_UNSUPPORTED: '当前模型的透明输出能力尚未确认，请选择纯白或纯色。',
    WORKFLOW_CORRECTION_REQUIRED: '请填写本次需要修正的内容。',
    WORKFLOW_ORIGINAL_BINDING_UNAVAILABLE: '父图的原始生成输入不可读，暂时不能恢复这次生成。',
    WORKFLOW_OUTPUT_UNRECOVERABLE: '任务记录仍在，但结果文件已不可读。当前操作不会重新发起生图。',
    'storage-quota': '浏览器存储空间不足，当前修改尚未保存。释放空间后可重试。',
    'revision-conflict': '工作流已被另一操作更新。当前输入保留，请重新读取后重试。',
  };
  return friendly[code] || message;
};
export function ImageTile({ image, original = false, className = '' }: { image: ImageRecord; original?: boolean; className?: string }) {
  const source = useImageBlobUrl((original ? image.blobId : image.thumbnailBlobId) || image.originalBlobId);
  return <div className={`wf-image ${className}`}>{source.url ? <img src={source.url} alt={image.fileName} loading="lazy" /> : source.error ? <span role="alert"><ImageOff size={22} />图片读取失败</span> : <LoaderCircle className="wf-spin" aria-label="读取图片" />}</div>;
}
export function Modal({ title, children, onClose, wide = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), titleId = useId();
  useEffect(() => { const prior = document.activeElement; ref.current?.showModal(); return () => { ref.current?.close(); if ((prior instanceof HTMLElement || prior instanceof SVGElement) && prior.isConnected) prior.focus(); }; }, []);
  return <dialog ref={ref} aria-labelledby={titleId} className={`wf-modal ${wide ? 'wf-modal-wide' : ''}`} onCancel={e => { if (e.target === e.currentTarget) { e.preventDefault(); onClose(); } }}><header><h2 id={titleId}>{title}</h2><button aria-label="关闭" onClick={onClose}><X size={18} /></button></header><div className="wf-modal-body">{children}</div></dialog>;
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) { return <div className="wf-empty"><strong>{title}</strong>{children}</div>; }
export function frameName(image: ImageRecord) {
  const f = image.sourceDetails?.capture.spec;
  return f ? `${f.animationName} · ${(f.effectiveTimeMicros / 1e6).toFixed(3)} s` : image.fileName;
}
