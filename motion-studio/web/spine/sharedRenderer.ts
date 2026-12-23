// Single shared offscreen WebGL renderer for the entire Motion Studio tab.
// Eliminates Chrome WebGL context exhaustion / `checkMaxIfStatementsInShader(0)` errors
// across left viewport, right viewport, and offscreen diagnostic contact sheets.
import * as PIXI from 'pixi.js';
import type { Spine } from '@pixi-spine/all-3.8';

let sharedApp: PIXI.Application | null = null;
let sharedCanvas: HTMLCanvasElement | null = null;
let contextLost = false;

function disposeShared() {
  if (sharedApp) {
    try {
      const gl = (sharedApp.renderer as PIXI.Renderer)?.gl;
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch { /* ignore */ }
    try {
      sharedApp.destroy(true, { children: false, texture: false, baseTexture: false });
    } catch { /* ignore */ }
  }
  sharedApp = null;
  sharedCanvas = null;
  contextLost = false;
}

export function getSharedPixiApp(width: number, height: number): PIXI.Application {
  const w = Math.max(64, Math.min(2048, Math.round(width)));
  const h = Math.max(64, Math.min(2048, Math.round(height)));

  if (sharedApp && (contextLost || (sharedApp.renderer as PIXI.Renderer)?.gl?.isContextLost?.())) {
    disposeShared();
  }

  if (!sharedApp) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      contextLost = true;
    }, false);
    canvas.addEventListener('webglcontextrestored', () => {
      contextLost = false;
    }, false);

    const app = new PIXI.Application({
      view: canvas,
      width: w,
      height: h,
      backgroundAlpha: 0,
      antialias: true,
      preserveDrawingBuffer: true,
      resolution: 1,
      powerPreference: 'default',
    });
    app.stop();
    sharedApp = app;
    sharedCanvas = canvas;
  } else if (sharedApp.screen.width !== w || sharedApp.screen.height !== h) {
    sharedApp.renderer.resize(w, h);
  }

  return sharedApp;
}

/** Renders `spine` onto the shared WebGL buffer and blits the result onto `targetCtx`. */
export function renderSpineToContext2D(
  spine: Spine,
  targetCtx: CanvasRenderingContext2D,
  width: number,
  height: number,
  clearTarget = true,
): void {
  const app = getSharedPixiApp(width, height);
  app.stage.removeChildren();
  app.stage.addChild(spine as unknown as PIXI.DisplayObject);
  try {
    app.renderer.render(app.stage, { clear: true });
    if (clearTarget) targetCtx.clearRect(0, 0, width, height);
    if (sharedCanvas) {
      targetCtx.drawImage(sharedCanvas, 0, 0, width, height, 0, 0, width, height);
    }
  } finally {
    app.stage.removeChildren();
  }
}

export function resetSharedPixiApp(): void {
  disposeShared();
}
