import type { ImageRecord } from '../role-production-workbench/projectDb';
import { Empty, ImageTile, frameName } from './ui';

type Props = { images: ImageRecord[]; frames: ImageRecord[]; results: ImageRecord[]; selectedId?: string; selectingId: string | null; disabled: boolean; onSelect: (image: ImageRecord) => void; onOpen: (image: ImageRecord) => void };

export function WorkflowSliceSources({ images, frames, results, selectedId, selectingId, disabled, onSelect, onOpen }: Props) {
  return <section className="wf-slice-sources" data-slice-source-gallery>
    <div className="wf-slice-source-heading"><div><h2>选择一张角色结果，生成拆分图</h2><p>这里包含上一步各动作帧的全部角色候选与修正结果。选图后，在右侧设置拆分方式。</p></div><span>{images.length} 张结果 · 单选</span></div>
    {!images.length ? <Empty title="上一步还没有角色生成结果"><p>先到第1步生成角色，保存后的图片会出现在这里。</p></Empty> : <div className="wf-slice-source-grid">{images.map(image => {
      const name = image.displayName || image.fileName;
      const selected = selectedId === image.imageId;
      const frame = frames.find(candidate => candidate.imageId === image.sourceFrameId);
      const derived = results.filter(result => result.generationSnapshot?.coreImageId === image.imageId).length;
      return <article key={image.imageId} className={`wf-slice-source-card ${selected ? 'is-selected' : ''}`} data-slice-source-id={image.imageId}>
        <button className="wf-slice-source-pick" aria-label={`选择此角色生成拆分图 ${name}`} aria-pressed={selected} disabled={disabled || image.workingStatus !== 'ready'} onClick={() => onSelect(image)}>
          <div className="wf-slice-source-art"><ImageTile image={image} /><span>{selectingId === image.imageId ? '正在选择…' : image.workingStatus !== 'ready' ? '需制作工作副本' : selected ? '✓ 本次拆分源图' : '点击选择此图'}</span></div>
          <strong>{name}</strong><small>{frame ? `来源帧：${frameName(frame)}` : image.parentImageId ? '角色修正结果' : '角色生成结果'}</small>
        </button>
        <footer><span>{derived ? `已有 ${derived} 张拆分图` : '尚未生成拆分图'}</span><button onClick={() => onOpen(image)} aria-label={`查看角色原图 ${name}`}>查看原图</button></footer>
      </article>;
    })}</div>}
  </section>;
}
