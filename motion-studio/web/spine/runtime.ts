// Standalone Pixi 7 + @pixi-spine/all-3.8 binary loader (zero dependency on sibling reskin code).
import * as PIXI from 'pixi.js';
import { AtlasAttachmentLoader, SkeletonBinary, Spine, TextureAtlas, type SkeletonData } from '@pixi-spine/all-3.8';

export type LoadedStudioSpine = {
  data: SkeletonData;
  atlas: TextureAtlas;
  createSpine: () => Spine;
  dispose: () => void;
};

async function blobToImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('贴图解码失败'));
      img.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function loadStudioSpine(
  skelBytes: Uint8Array,
  atlasText: string,
  pageBlobs: Record<string, Blob>,
): Promise<LoadedStudioSpine> {
  const baseTextures: PIXI.BaseTexture[] = [];
  const atlas = await new Promise<TextureAtlas>((resolve, reject) => {
    let settled = false;
    const finish = (a: TextureAtlas | null, err?: unknown) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else if (!a) reject(new Error('图集解析为空'));
      else resolve(a);
    };
    try {
      new TextureAtlas(
        atlasText,
        (pageName, cb) => {
          const blob = pageBlobs[pageName] ?? pageBlobs[Object.keys(pageBlobs)[0]];
          if (!blob) {
            finish(null, new Error(`缺少贴图页: ${pageName}`));
            return;
          }
          blobToImage(blob).then((img) => {
            const bt = PIXI.BaseTexture.from(img, {
              alphaMode: PIXI.ALPHA_MODES.PMA,
            });
            baseTextures.push(bt);
            cb(bt as never);
          }).catch((e) => finish(null, e));
        },
        (loaded) => finish(loaded ?? null),
      );
    } catch (err) {
      finish(null, err);
    }
  });

  // Suppress noisy expected 3.8.75 diagnostic console log from @pixi-spine/runtime-3.8 if any.
  const parser = new SkeletonBinary(new AtlasAttachmentLoader(atlas));
  const origErr = console.error;
  console.error = (...args: unknown[]) => {
    const msg = args.map(String).join(' ');
    if (msg.includes('3.8.75')) return;
    origErr(...args);
  };
  let data: SkeletonData;
  try {
    data = parser.readSkeletonData(skelBytes);
  } finally {
    console.error = origErr;
  }

  let disposed = false;
  return {
    data,
    atlas,
    createSpine: () => new Spine(data),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      atlas.dispose();
      for (const bt of baseTextures) if (!bt.destroyed) bt.destroy();
    },
  };
}

export function poseSpineAt(spine: Spine, animationName: string, timeSec: number, durationSec: number): void {
  spine.state.clearTracks();
  spine.skeleton.setToSetupPose();
  if (spine.skeleton.data.findAnimation(animationName)) {
    spine.state.setAnimation(0, animationName, false);
    spine.state.update(Math.max(0, Math.min(durationSec, timeSec)));
    spine.state.apply(spine.skeleton);
  }
  spine.skeleton.updateWorldTransform();
  spine.update(0);
}

export type Bounds = { left: number; top: number; right: number; bottom: number };

export function computeAnimationBounds(spine: Spine, animationName: string, durationSec: number): Bounds {
  const steps = Math.max(2, Math.min(40, Math.ceil(durationSec * 20)));
  let box: Bounds | null = null;
  spine.scale.set(1);
  spine.position.set(0);
  for (let i = 0; i <= steps; i += 1) {
    poseSpineAt(spine, animationName, (durationSec * i) / steps, durationSec);
    for (const slot of spine.skeleton.slots as unknown as Array<{ currentMesh?: PIXI.SimpleMesh | null }>) {
      slot.currentMesh?.geometry.getBuffer('aVertexPosition').update();
    }
    const b = spine.getLocalBounds();
    if (b.right > b.left && b.bottom > b.top) {
      box = box
        ? {
          left: Math.min(box.left, b.left),
          top: Math.min(box.top, b.top),
          right: Math.max(box.right, b.right),
          bottom: Math.max(box.bottom, b.bottom),
        }
        : { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
    }
  }
  return box ?? { left: -100, top: -180, right: 100, bottom: 20 };
}
