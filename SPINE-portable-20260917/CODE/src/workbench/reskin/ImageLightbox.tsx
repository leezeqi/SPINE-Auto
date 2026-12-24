import { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';

export type LightboxImage = { src: string; title: string; transparent?: boolean };

export function ImageLightbox({ image, onClose }: { image: LightboxImage; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [actualSize, setActualSize] = useState(false);
  useEffect(() => { setActualSize(false); }, [image.src]);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className="rs-lightbox" data-reskin-lightbox aria-label={`查看大图：${image.title}`}
    onCancel={(event) => { if (event.target === dialog.current) { event.preventDefault(); onClose(); } }}
    onClick={(event) => { if (event.target === dialog.current) onClose(); }}>
    <header className="rs-lightbox-head">
      <strong>{image.title}</strong>
      <button type="button" className="rs-quiet" onClick={() => setActualSize((value) => !value)}>
        {actualSize ? <><Minimize2 size={14} aria-hidden="true" />适应窗口</> : <><Maximize2 size={14} aria-hidden="true" />100% 原图</>}
      </button>
      <button type="button" className="rs-lightbox-close" aria-label="关闭大图" onClick={onClose}><X size={18} /></button>
    </header>
    <div className="rs-lightbox-body" data-transparent={image.transparent || undefined} data-actual={actualSize || undefined}>
      <img src={image.src} alt={image.title} title={actualSize ? '点击适应窗口' : '点击查看 100% 原图'} onClick={() => setActualSize((value) => !value)} />
    </div>
  </dialog>;
}
