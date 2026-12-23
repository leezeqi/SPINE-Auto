// Packages Spine-editor-ready files alongside the runtime export:
// 1. Backwards-compatible `unpackAtlasRegionsTo1x` & `normalizeEditorSkelBytes` helpers.
// 2. Pure Single-Skin (`default`, Option B) full-resolution (`2x` straight-alpha preserved!) Spine 3.8.75
//    editor bundle (`buildCleanSingleSkinEditorBundle`):
//    - Purges unreferenced dead atlas slices (`attachmentUses === 0`) and hidden obsolete parts;
//    - Preserves full 2x crisp straight-alpha `images/*.png` without shrinking to 1x or round-tripping PMA,
//      adjusting `RegionAttachment` scale in `editor.skel` so world geometry stays 1:1 identical;
//    - Synthesizes complete `nonessential` metadata (`fps: 30`, `imagesPath: './images/'`, mesh hull `edges`,
//      original pixel dimensions, bone colors) even when the source template omitted nonessential data;
//    - Optionally injects a default-off (`attachment = 0`), 45%-opacity `1:1` `[REF_同姿势母版]` background
//      reference slot at slot 0 so Spine 3.8 artists can toggle the exact Pose Master overlay in 1 click.
// Pure module: no DOM, no bare package imports.

import type { TemplateAtlasRegion } from '../template-index/staticTemplateContracts.ts';
import { extractOriginalPart, parseAtlasRegionRotate } from './core/atlasPage.ts';
import { parseAtlasText, type AtlasRegionEntry } from './core/atlasWrite.ts';
import type { RgbaImage } from './core/contracts.ts';
import { resizeRgba } from './core/resample.ts';
import {
  internString,
  readSkel,
  refString,
  writeSkel,
  type SkelAttachment,
  type SkelDoc,
  type SkelMesh,
  type SkelSlotAttachments,
} from './skel/codec.ts';
import { decoupleLinkedMeshes, toBoneLocal, type BoneWorld } from './skel/pose.ts';

export const SPINE_LAUNCHER_CMD = '双击打开Spine工程.cmd';
export const SPINE_PROJECT_DIR = 'spine-project';
export const SPINE_EDITOR_VERSION = '3.8.75';
export const EDITOR_POSE_REF_REGION = '_ref_pose_master';
export const EDITOR_POSE_REF_SLOT = '[REF_同姿势母版]';

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu;
const DEFAULT_BONE_COLOR = -16843009; // 0x9b9b9bff
const DEFAULT_HELPER_COLOR = -1; // 0xffffffff
const POSE_REF_TINT = -141; // 0xffffff73 (~45% alpha white)

/** Removes `.skel.bytes` / `.skel` to obtain the project base name used for `.skel` and `.spine`. */
export function spineProjectBaseName(skeletonName: string): string {
  const leaf = skeletonName.slice(Math.max(skeletonName.lastIndexOf('/'), skeletonName.lastIndexOf('\\')) + 1);
  const stripped = leaf.replace(/\.skel(?:\.bytes)?$/iu, '');
  const clean = stripped.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').replace(/[. ]+$/gu, '');
  return clean && !WINDOWS_RESERVED.test(clean) ? clean : 'spine-project';
}

/** Ensures a region name is a safe relative zip path under `images/`. */
export function isSafeRegionPath(regionName: string): boolean {
  if (!regionName || regionName.length > 240 || regionName.startsWith('/') || regionName.includes('\\')) return false;
  const segments = regionName.split('/');
  return segments.every((segment) => (
    segment.length > 0
    && segment !== '.'
    && segment !== '..'
    && !/[<>:"|?*\u0000-\u001f]/u.test(segment)
    && !/[. ]$/u.test(segment)
    && !WINDOWS_RESERVED.test(segment)
  ));
}

/**
 * Points an editor copy of a Spine 3.8.75 skeleton at `./images/` when nonessential data is already
 * present. Keeps `nonessential === null` intact for raw byte-preserving callers; full editor export
 * uses `buildCleanSingleSkinEditorBundle` below to synthesize complete `nonessential` mesh edges.
 */
export function normalizeEditorSkelBytes(skeletonBytes: Uint8Array): Uint8Array {
  try {
    const doc = readSkel(skeletonBytes);
    if (doc.nonessential === null || doc.nonessential.imagesPath === './images/') return skeletonBytes;
    doc.nonessential = { ...doc.nonessential, imagesPath: './images/' };
    return writeSkel(doc);
  } catch {
    return skeletonBytes;
  }
}

function geometryOf(pageName: string, region: AtlasRegionEntry): TemplateAtlasRegion {
  const numbers = (key: string) => (
    region.lines.find((line) => line.trimStart().startsWith(`${key}:`))?.split(':')[1]?.split(',').map((v) => Number(v.trim())) ?? []
  );
  const textureRotate = parseAtlasRegionRotate(region.lines);
  const turned = textureRotate === 2 || textureRotate === 6;
  const [rawW, rawH] = numbers('size');
  const width = Number.isFinite(rawW) && rawW > 0 ? rawW : (turned ? region.packedHeight : region.packedWidth);
  const height = Number.isFinite(rawH) && rawH > 0 ? rawH : (turned ? region.packedWidth : region.packedHeight);
  const [origW, origH] = numbers('orig');
  const [offX, offY] = numbers('offset');
  return {
    name: region.name,
    pageName,
    x: region.x,
    y: region.y,
    packedWidth: region.packedWidth,
    packedHeight: region.packedHeight,
    width,
    height,
    originalWidth: Number.isFinite(origW) && origW > 0 ? origW : width,
    originalHeight: Number.isFinite(origH) && origH > 0 ? origH : height,
    offsetX: Number.isFinite(offX) ? offX : 0,
    offsetY: Number.isFinite(offY) ? offY : 0,
    textureRotate,
  };
}

/**
 * Unpacks every valid region from the final output atlas (premultiplied RGBA) into straight-alpha
 * 1x images matching the 1x attachment sizes stored in the runtime `.skel` file.
 */
export function unpackAtlasRegionsTo1x(
  atlasText: string,
  pagesPma: Array<{ name: string; image: RgbaImage }>,
  outputScale = 1,
): Array<{ regionName: string; image: RgbaImage }> {
  const scale = Number.isFinite(outputScale) && outputScale > 1 ? outputScale : 1;
  const pageMap = new Map(pagesPma.map((entry) => [entry.name, entry.image]));
  const doc = parseAtlasText(atlasText);
  const seen = new Set<string>();
  const out: Array<{ regionName: string; image: RgbaImage }> = [];

  for (const page of doc.pages) {
    const pageImage = pageMap.get(page.name);
    if (!pageImage) continue;
    for (const entry of page.regions) {
      if (seen.has(entry.name) || !isSafeRegionPath(entry.name)) continue;
      if (
        entry.packedWidth <= 0 || entry.packedHeight <= 0
        || entry.x < 0 || entry.y < 0
        || entry.x + entry.packedWidth > pageImage.width
        || entry.y + entry.packedHeight > pageImage.height
      ) continue;
      const full = extractOriginalPart(pageImage, geometryOf(page.name, entry));
      const image = scale > 1
        ? resizeRgba(full, Math.max(1, Math.round(full.width / scale)), Math.max(1, Math.round(full.height / scale)), false)
        : full;
      seen.add(entry.name);
      out.push({ regionName: entry.name, image });
    }
  }
  return out;
}

function attachmentRegionOf(doc: SkelDoc, key: number, attachment: SkelAttachment): string | null {
  if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') return null;
  return refString(doc, attachment.path) ?? refString(doc, attachment.name) ?? refString(doc, key);
}

/** Synthesizes closed outer perimeter hull edges (in Spine 3.8 `vertexIndex * 2` format) when missing. */
export function synthesizeEditorMeshEdges(mesh: SkelMesh): number[] {
  const vertexCount = Math.floor(mesh.uvs.length / 2);
  const hullCount = mesh.hullLength >= 2 && mesh.hullLength <= vertexCount ? mesh.hullLength : vertexCount;
  if (hullCount < 2) return [];
  const edges: number[] = [];
  for (let i = 0; i < hullCount; i += 1) {
    const next = (i + 1) % hullCount;
    edges.push(i * 2, next * 2);
  }
  return edges;
}

function shiftAllSlotIndicesByOne(doc: SkelDoc): void {
  for (const pc of doc.paths) pc.target += 1;
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      group.slot += 1;
      for (const entry of group.entries) {
        if (entry.attachment.type === 'clipping') entry.attachment.endSlot += 1;
      }
    }
  }
  for (const anim of doc.animations) {
    for (const s of anim.slots) s.slot += 1;
    for (const d of anim.deform) for (const s of d.slots) s.slot += 1;
    for (const o of anim.drawOrder) {
      o.offsets = o.offsets.map(([slot, offset]) => [slot + 1, offset]);
    }
  }
}

function guideToWorld(worldToImage: readonly [number, number, number, number, number, number], gx: number, gy: number): [number, number] {
  const [a, b, c, d, tx, ty] = worldToImage;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-9) return [gx, gy];
  const rx = gx - tx;
  const ry = gy - ty;
  return [(rx * d - ry * c) / det, (ry * a - rx * b) / det];
}

export type PoseReferenceOverlayInput = {
  /** Full-resolution Pose Master image (placed at 1:1 over the 1024×1024 guide camera frame). */
  image: RgbaImage;
  /** `PoseFrame.worldToImage` matrix from the idle reference frame. */
  worldToImage: [number, number, number, number, number, number];
  /** Root bone (`bones[0]`) world transform in the same frame space as `worldToImage`. */
  rootBoneWorld: BoneWorld;
  /** Guide canvas size (defaults to 1024). */
  guideSize?: number;
};

export type CleanSingleSkinEditorBundle = {
  /** Spine 3.8.75 editor `.skel` with single `default` skin, complete `nonessential` mesh edges, and 2x scale compensation. */
  editorSkelBytes: Uint8Array;
  /** Clean full-resolution straight-alpha `images/*.png` entries (no dead/hidden clutter, no 2x->1x blur!). */
  images: Array<{ regionName: string; image: RgbaImage }>;
};

/**
 * Builds the Option-B pure single-skin (`default`) Spine 3.8.75 editor package:
 * - Drops all unreferenced dead atlas regions (`attachmentUses === 0`) and hidden obsolete regions;
 * - Uses `directStraightParts` (at full `outputScale`, e.g. 2x straight-alpha) directly without PMA loss or 1x shrinking,
 *   and extracts remaining active regions from `pagesPma` at full `outputScale` resolution;
 * - Adjusts `RegionAttachment` dimensions & `scaleX/scaleY` in `editorSkelBytes` so 2x PNGs render at exact 1x world size in Spine 3.8;
 * - Synthesizes full `nonessential` metadata (`fps: 30`, `imagesPath: './images/'`, mesh hull `edges`, original image sizes, bone colors);
 * - Optionally prepends a default-off (`attachment = 0`), 45%-opacity `1:1` `[REF_同姿势母版]` reference mesh slot on `root`.
 */
export function buildCleanSingleSkinEditorBundle(input: {
  skeletonBytes: Uint8Array;
  atlasText: string;
  pagesPma: Array<{ name: string; image: RgbaImage }>;
  outputScale?: 1 | 2;
  /** Full-resolution (already at `outputScale`) straight-alpha part images by regionName, bypassing PMA atlas loss. */
  directStraightParts?: ReadonlyMap<string, RgbaImage>;
  /** Region names explicitly hidden in this run (excluded from `images/` and cleared from active skin slots). */
  hiddenRegions?: ReadonlySet<string>;
  /** Optional 1:1 Pose Master overlay inserted as a toggleable background slot in the editor skeleton. */
  poseReference?: PoseReferenceOverlayInput | null;
}): CleanSingleSkinEditorBundle {
  const scale = input.outputScale === 2 ? 2 : 1;
  const hidden = input.hiddenRegions ?? new Set<string>();
  const doc = readSkel(input.skeletonBytes);

  // 1. Decouple LinkedMeshes so every mesh has independent editable geometry & deform timelines.
  decoupleLinkedMeshes(doc);

  // 2. Collapse into a single clean `default` skin (Option B) and strip hidden attachments.
  const mergedBySlot = new Map<number, SkelSlotAttachments>();
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      let target = mergedBySlot.get(group.slot);
      if (!target) {
        target = { slot: group.slot, entries: [] };
        mergedBySlot.set(group.slot, target);
      }
      for (const entry of group.entries) {
        const regionName = attachmentRegionOf(doc, entry.key, entry.attachment);
        if (regionName && hidden.has(regionName)) continue;
        const keyStr = refString(doc, entry.key);
        const existingIdx = target.entries.findIndex((e) => refString(doc, e.key) === keyStr);
        if (existingIdx >= 0) target.entries[existingIdx] = entry;
        else target.entries.push(entry);
      }
    }
  }
  const cleanSlots = [...mergedBySlot.values()]
    .filter((g) => g.entries.length > 0)
    .sort((a, b) => a.slot - b.slot);
  doc.skins = [{ isDefault: true, name: 0, bones: [], ik: [], transform: [], path: [], slots: cleanSlots }];

  // Clear setup attachment on any slot whose setup attachment was hidden/removed, and remove hidden animation swaps.
  const validKeysBySlot = new Map<number, Set<number>>(
    cleanSlots.map((g) => [g.slot, new Set(g.entries.map((e) => e.key))]),
  );
  doc.slots.forEach((slot, slotIdx) => {
    if (slot.attachment !== 0 && !validKeysBySlot.get(slotIdx)?.has(slot.attachment)) {
      slot.attachment = 0;
    }
  });
  for (const anim of doc.animations) {
    // Collapse deform skin indices to 0 (single default skin) and drop deform tracks for removed attachments.
    const mergedDeformSlots = new Map<number, typeof anim.deform[number]['slots'][number]>();
    for (const d of anim.deform) {
      for (const s of d.slots) {
        const allowed = validKeysBySlot.get(s.slot);
        if (!allowed) continue;
        const keptAtts = s.attachments.filter((a) => allowed.has(a.key));
        if (!keptAtts.length) continue;
        const prev = mergedDeformSlots.get(s.slot);
        if (!prev) mergedDeformSlots.set(s.slot, { slot: s.slot, attachments: [...keptAtts] });
        else {
          for (const a of keptAtts) {
            if (!prev.attachments.some((p) => p.key === a.key)) prev.attachments.push(a);
          }
        }
      }
    }
    anim.deform = mergedDeformSlots.size ? [{ skin: 0, slots: [...mergedDeformSlots.values()] }] : [];
    for (const s of anim.slots) {
      const allowed = validKeysBySlot.get(s.slot);
      for (const tl of s.timelines) {
        if (tl.type !== 0) continue;
        for (const frame of tl.frames) {
          const ref = frame.values[1] as number;
          if (ref !== 0 && !allowed?.has(ref)) frame.values[1] = 0;
        }
      }
    }
  }

  // 3. Collect ONLY active referenced regions (automatically purging dead unreferenced atlas slices!).
  const activeRegions = new Set<string>();
  for (const group of doc.skins[0].slots) {
    for (const entry of group.entries) {
      const regionName = attachmentRegionOf(doc, entry.key, entry.attachment);
      if (regionName && isSafeRegionPath(regionName)) activeRegions.add(regionName);
    }
  }

  // 4. Resolve full-resolution straight-alpha images (preferring directStraightParts, else unpacking pagesPma WITHOUT shrinking 2x to 1x!).
  const pageMap = new Map(input.pagesPma.map((p) => [p.name, p.image]));
  const atlasDoc = parseAtlasText(input.atlasText);
  const atlasLookup = new Map<string, { pageImage: RgbaImage; geom: TemplateAtlasRegion }>();
  for (const page of atlasDoc.pages) {
    const pageImage = pageMap.get(page.name);
    if (!pageImage) continue;
    for (const entry of page.regions) {
      if (atlasLookup.has(entry.name) || !isSafeRegionPath(entry.name)) continue;
      if (
        entry.packedWidth <= 0 || entry.packedHeight <= 0
        || entry.x < 0 || entry.y < 0
        || entry.x + entry.packedWidth > pageImage.width
        || entry.y + entry.packedHeight > pageImage.height
      ) continue;
      atlasLookup.set(entry.name, { pageImage, geom: geometryOf(page.name, entry) });
    }
  }

  const images: Array<{ regionName: string; image: RgbaImage }> = [];
  const exportedSizeByRegion = new Map<string, { width: number; height: number }>();

  for (const regionName of [...activeRegions].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const direct = input.directStraightParts?.get(regionName);
    if (direct && direct.width > 0 && direct.height > 0) {
      images.push({ regionName, image: direct });
      exportedSizeByRegion.set(regionName, { width: direct.width, height: direct.height });
      continue;
    }
    const packed = atlasLookup.get(regionName);
    if (packed) {
      const fullRes = extractOriginalPart(packed.pageImage, packed.geom);
      images.push({ regionName, image: fullRes });
      exportedSizeByRegion.set(regionName, { width: fullRes.width, height: fullRes.height });
    }
  }

  // 5. Adjust `SkelRegion` width/height & scaleX/scaleY so 2x full-res PNGs display at exact 1:1 world size in Spine 3.8 Editor,
  //    and synthesize complete `nonessential` metadata (`fps: 30`, `./images/`, mesh hull edges, bone colors).
  doc.nonessential = {
    fps: doc.nonessential?.fps && doc.nonessential.fps > 0 ? doc.nonessential.fps : 30,
    imagesPath: './images/',
    audioPath: doc.nonessential?.audioPath ?? '',
  };
  for (const bone of doc.bones) {
    if (bone.color === null) bone.color = DEFAULT_BONE_COLOR;
  }

  for (const group of doc.skins[0].slots) {
    for (const entry of group.entries) {
      const att = entry.attachment;
      const regionName = attachmentRegionOf(doc, entry.key, att);
      const imgSize = regionName ? exportedSizeByRegion.get(regionName) : undefined;
      if (att.type === 'region') {
        if (imgSize && imgSize.width > 0 && imgSize.height > 0 && (att.width !== imgSize.width || att.height !== imgSize.height)) {
          const worldW = att.width * att.scaleX;
          const worldH = att.height * att.scaleY;
          att.width = imgSize.width;
          att.height = imgSize.height;
          att.scaleX = worldW / imgSize.width;
          att.scaleY = worldH / imgSize.height;
        } else if (!imgSize && scale > 1) {
          const worldW = att.width * att.scaleX;
          const worldH = att.height * att.scaleY;
          att.width *= scale;
          att.height *= scale;
          att.scaleX = worldW / att.width;
          att.scaleY = worldH / att.height;
        }
      } else if (att.type === 'mesh') {
        const w = imgSize?.width ?? att.nonessential?.width ?? 64;
        const h = imgSize?.height ?? att.nonessential?.height ?? 64;
        const existingEdges = att.nonessential?.edges;
        att.nonessential = {
          edges: existingEdges && existingEdges.length >= 4 ? existingEdges : synthesizeEditorMeshEdges(att),
          width: w,
          height: h,
        };
      } else if (att.type === 'linkedmesh') {
        att.size = [imgSize?.width ?? att.size?.[0] ?? 64, imgSize?.height ?? att.size?.[1] ?? 64];
      } else {
        att.color = att.color ?? DEFAULT_HELPER_COLOR;
      }
    }
  }

  // 6. Optional `1:1 [REF_同姿势母版]` toggleable background reference slot at slot 0 (default OFF `attachment = 0` so safe on export).
  if (input.poseReference && input.poseReference.image.width > 0 && input.poseReference.image.height > 0 && doc.bones.length > 0) {
    const { image: poseImg, worldToImage, rootBoneWorld, guideSize = 1024 } = input.poseReference;
    const cornersGuide: Array<[number, number]> = [
      [0, 0],
      [guideSize, 0],
      [guideSize, guideSize],
      [0, guideSize],
    ];
    const xy: number[] = [];
    for (const [gx, gy] of cornersGuide) {
      const [wx, wy] = guideToWorld(worldToImage, gx, gy);
      const [lx, ly] = toBoneLocal(rootBoneWorld, wx, wy);
      xy.push(lx, ly);
    }
    if (xy.every((v) => Number.isFinite(v))) {
      shiftAllSlotIndicesByOne(doc);
      const refKey = internString(doc, EDITOR_POSE_REF_SLOT);
      const refPath = internString(doc, EDITOR_POSE_REF_REGION);
      doc.slots.unshift({
        name: EDITOR_POSE_REF_SLOT,
        bone: 0,
        color: POSE_REF_TINT,
        darkColor: -1,
        attachment: 0, // Default unchecked in Spine Tree so accidental export never renders the reference backdrop
        blendMode: 0,
      });
      const refMesh: SkelMesh = {
        type: 'mesh',
        name: refKey,
        path: refPath,
        color: -1,
        uvs: [0, 0, 1, 0, 1, 1, 0, 1],
        triangles: [0, 1, 2, 0, 2, 3],
        vertices: { weighted: false, xy },
        hullLength: 4,
        nonessential: {
          edges: [0, 2, 2, 4, 4, 6, 6, 0],
          width: poseImg.width,
          height: poseImg.height,
        },
      };
      doc.skins[0].slots.unshift({
        slot: 0,
        entries: [{ key: refKey, attachment: refMesh }],
      });
      images.push({ regionName: EDITOR_POSE_REF_REGION, image: poseImg });
    }
  }

  return {
    editorSkelBytes: writeSkel(doc),
    images,
  };
}

const OPEN_SPINE_PS1 = `\uFEFF$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Wait-AndExit([int]$Code = 0) {
    Write-Host ''
    try { [void](Read-Host '按回车键关闭窗口') } catch { }
    exit $Code
}

function Find-SpineExecutables {
    $candidates = New-Object System.Collections.Generic.List[string]
    if ($env:SPINE_CLI_PATH) { $candidates.Add($env:SPINE_CLI_PATH) }
    foreach ($cmdName in @('Spine.com', 'Spine.exe')) {
        $cmd = Get-Command $cmdName -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($cmd -and $cmd.Source) { $candidates.Add($cmd.Source) }
    }
    foreach ($regPath in @(
        'Registry::HKEY_CLASSES_ROOT\\SpineProject\\shell\\open\\command',
        'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Spine.exe',
        'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Spine.exe'
    )) {
        try {
            $item = Get-ItemProperty -LiteralPath $regPath -ErrorAction Stop
            $raw = [string]$item.'(default)'
            if ($raw) {
                if ($raw -match '"([^"]+Spine\\.(?:exe|com))"') { $candidates.Add($Matches[1]) }
                elseif ($raw -match '([^\\s"]+Spine\\.(?:exe|com))') { $candidates.Add($Matches[1]) }
            }
        } catch { }
    }
    try {
        $assoc = (Get-ItemProperty -LiteralPath 'Registry::HKEY_CLASSES_ROOT\\.spine' -ErrorAction Stop).'(default)'
        if ($assoc) {
            $raw = [string](Get-ItemProperty -LiteralPath "Registry::HKEY_CLASSES_ROOT\\$assoc\\shell\\open\\command" -ErrorAction Stop).'(default)'
            if ($raw -match '"([^"]+Spine\\.(?:exe|com))"') { $candidates.Add($Matches[1]) }
            elseif ($raw -match '([^\\s"]+Spine\\.(?:exe|com))') { $candidates.Add($Matches[1]) }
        }
    } catch { }
    foreach ($uninstallRoot in @(
        'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
        'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
    )) {
        try {
            Get-ItemProperty -Path $uninstallRoot -ErrorAction SilentlyContinue |
                Where-Object { $_.DisplayName -match 'Spine' -and $_.InstallLocation } |
                ForEach-Object {
                    $candidates.Add((Join-Path $_.InstallLocation 'Spine.com'))
                    $candidates.Add((Join-Path $_.InstallLocation 'Spine.exe'))
                }
        } catch { }
    }
    foreach ($drive in ([System.IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' -and $_.IsReady })) {
        $root = $drive.RootDirectory.FullName
        foreach ($rel in @(
            'Program Files\\Spine',
            'Program Files (x86)\\Spine',
            'Spine',
            'Tools\\Spine',
            'Software\\Spine',
            'Apps\\Spine'
        )) {
            $dir = Join-Path $root $rel
            $candidates.Add((Join-Path $dir 'Spine.com'))
            $candidates.Add((Join-Path $dir 'Spine.exe'))
        }
    }

    $cli = $null
    $gui = $null
    foreach ($candidate in $candidates) {
        if (-not $candidate) { continue }
        $clean = $candidate.Trim('"')
        if (Test-Path -LiteralPath $clean -PathType Leaf) {
            $folder = Split-Path -Parent $clean
            $comPath = Join-Path $folder 'Spine.com'
            $exePath = Join-Path $folder 'Spine.exe'
            if (-not $cli) {
                if (Test-Path -LiteralPath $comPath -PathType Leaf) { $cli = $comPath }
                else { $cli = $clean }
            }
            if (-not $gui) {
                if (Test-Path -LiteralPath $exePath -PathType Leaf) { $gui = $exePath }
                else { $gui = $clean }
            }
            if ($cli -and $gui) { break }
        }
    }
    return [pscustomobject]@{ Cli = $cli; Gui = $gui }
}

function Prompt-ForSpineExe {
    Add-Type -AssemblyName System.Windows.Forms | Out-Null
    $dialog = New-Object System.Windows.Forms.OpenFileDialog
    $dialog.Title = '请选择你电脑上安装的 Spine.exe'
    $dialog.Filter = 'Spine 程序 (Spine.exe;Spine.com)|Spine.exe;Spine.com|所有程序 (*.exe)|*.exe'
    $dialog.Multiselect = $false
    if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        $chosen = $dialog.FileName
        $folder = Split-Path -Parent $chosen
        $comPath = Join-Path $folder 'Spine.com'
        $exePath = Join-Path $folder 'Spine.exe'
        return [pscustomobject]@{
            Cli = $(if (Test-Path -LiteralPath $comPath -PathType Leaf) { $comPath } else { $chosen })
            Gui = $(if (Test-Path -LiteralPath $exePath -PathType Leaf) { $exePath } else { $chosen })
        }
    }
    return $null
}

$scriptDir = $PSScriptRoot
$baseDir = if ($env:SPINE_OPEN_DIR) { $env:SPINE_OPEN_DIR.TrimEnd('\\') } else { Split-Path -Parent $scriptDir }
$configPath = Join-Path $scriptDir 'config.json'
if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
    Write-Host '找不到配置文件 spine-project\\config.json，请确认压缩包已完整解压后再运行。' -ForegroundColor Red
    Wait-AndExit 1
}

$config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
$spineFile = Join-Path $baseDir ([string]$config.spineFileName)
$skelFile = Join-Path $baseDir (([string]$config.editorSkelPath) -replace '/', '\\')
$version = if ($config.version) { [string]$config.version } else { '3.8.75' }

$found = Find-SpineExecutables
if ((Test-Path -LiteralPath $spineFile -PathType Leaf) -and (Get-Item -LiteralPath $spineFile).Length -gt 0) {
    Write-Host "正在打开 Spine 工程：$($config.spineFileName)" -ForegroundColor Green
    if ($found.Gui) {
        Start-Process -FilePath $found.Gui -ArgumentList @("""$spineFile""")
    } else {
        Start-Process -FilePath $spineFile
    }
    exit 0
}

if (-not (Test-Path -LiteralPath $skelFile -PathType Leaf)) {
    Write-Host "找不到骨骼文件：$($config.editorSkelPath)，请确认压缩包已完整解压。" -ForegroundColor Red
    Wait-AndExit 1
}

if (-not $found.Cli) {
    Write-Host '没有自动找到你电脑上的 Spine 程序，请在弹出的窗口中选择 Spine.exe。' -ForegroundColor Yellow
    $picked = Prompt-ForSpineExe
    if (-not $picked) {
        Write-Host '未选择 Spine.exe。安装 Spine 后再次双击本文件即可自动生成并打开工程。' -ForegroundColor Yellow
        Write-Host '（图片已自动解包到 images\\ 文件夹，骨骼文件已准备好。）'
        Wait-AndExit 1
    }
    $found = $picked
}

Write-Host "正在使用 Spine ($version) 自动生成工程文件：$($config.spineFileName)" -ForegroundColor Cyan
Write-Host '请稍等几秒到几十秒，不要关闭此窗口……'
$cliArgs = @('-u', $version, '-i', """$skelFile""", '-o', """$spineFile""", '-r')
$proc = Start-Process -FilePath $found.Cli -ArgumentList $cliArgs -Wait -NoNewWindow -PassThru

if (-not ((Test-Path -LiteralPath $spineFile -PathType Leaf) -and (Get-Item -LiteralPath $spineFile).Length -gt 0)) {
    Write-Host ''
    Write-Host "自动生成失败（退出码：$($proc.ExitCode)）。" -ForegroundColor Red
    Write-Host "请确认你的 Spine 已激活且能够启动 $version 版本。"
    Write-Host "图片已自动解包在 images\\ 文件夹，也可在 Spine 中通过“导入数据”打开 $($config.editorSkelPath)。"
    Wait-AndExit 1
}

Write-Host "生成完成，正在打开：$($config.spineFileName)" -ForegroundColor Green
Start-Process -FilePath $found.Gui -ArgumentList @("""$spineFile""")
exit 0
`.replace(/\r?\n/gu, '\r\n');

const OPEN_SPINE_CMD = [
  '@echo off',
  'set "SPINE_OPEN_DIR=%~dp0"',
  `powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0${SPINE_PROJECT_DIR}\\open-spine.ps1"`,
  '',
].join('\r\n');

const utf8 = new TextEncoder();

export function buildSpineProjectHelperFiles(input: {
  baseName: string;
  editorSkelPath: string;
  spineFileName: string;
}): Record<string, Uint8Array> {
  const config = {
    schemaVersion: 1,
    baseName: input.baseName,
    editorSkelPath: input.editorSkelPath,
    spineFileName: input.spineFileName,
    version: SPINE_EDITOR_VERSION,
  };
  return {
    [SPINE_LAUNCHER_CMD]: utf8.encode(OPEN_SPINE_CMD),
    [`${SPINE_PROJECT_DIR}/open-spine.ps1`]: utf8.encode(OPEN_SPINE_PS1),
    [`${SPINE_PROJECT_DIR}/config.json`]: utf8.encode(`${JSON.stringify(config, null, 2)}\n`),
  };
}
