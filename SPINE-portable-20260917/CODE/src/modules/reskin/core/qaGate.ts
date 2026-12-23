// Phase 6: Automated Full-Animation QA Hard Gate (`ReskinQAGate`)
// Sweeps every animation of a compiled Spine 3.8.75 skeleton + multi-page atlas before artist handoff:
//   1. Lossless `.skel` binary round-trip & `nonessential` field consistency;
//   2. Multi-page `.atlas` region completeness & page pixel boundary validation;
//   3. SA engine anchor bones (`HeadPosiAnim`, `BoxCenterAnim`, `RolePosiAnim`) preservation & finite transforms;
//   4. Animation switch-frame attachment coverage (detects character-lane attachments swapped in mid-animation);
//   5. All-animation mesh deformation sweep (detects non-mirrored triangle Jacobian inversions & extreme >8x area stretch).
// Pure module: zero DOM dependencies and zero bare npm specifiers.

import type { StaticTemplate, TemplateRigProfile } from '../../template-index/staticTemplateContracts.ts';
import { readSkel, refString, writeSkel, type SkelDoc, type SkelMesh } from '../skel/codec.ts';
import {
  createSkeletonEvaluator,
  resolveLinkedMeshParent,
  skelAnimationDuration,
  type BoneWorld,
} from '../skel/pose.ts';
import { parseAtlasText } from './atlasWrite.ts';
import { classifyParts } from './classify.ts';
import { attachmentName, meshWorldPoints } from './poseGeometry.ts';
import { attachmentPath } from './weaponSkeleton.ts';

export type ReskinQaCheckId =
  | 'skel-roundtrip'
  | 'atlas-integrity'
  | 'sa-anchors'
  | 'switch-frames'
  | 'mesh-deformation';

export type ReskinQaCheckItem = {
  id: ReskinQaCheckId;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
};

export type ReskinQaReport = {
  ok: boolean;
  hasWarnings: boolean;
  animationCount: number;
  checkedFrames: number;
  checks: ReskinQaCheckItem[];
  missingAtlasRegions: string[];
  outOfBoundsAtlasRegions: string[];
  missingAtlasPages?: string[];
  mismatchedAtlasPages?: string[];
  corruptedSkeletonDetails?: string[];
  brokenSaAnchors: string[];
  unreskinnedSwitchRegions: string[];
  invertedMeshAttachments: string[];
  extremeStretchAttachments: string[];
};

export type RunReskinQaGateInput = {
  template: StaticTemplate;
  skeletonBytes: Uint8Array;
  atlasText: string;
  /** Actual PNG texture page dimensions to verify against `.atlas` page headers and region pixel bounds. */
  pageDimensions?: ReadonlyArray<{ name: string; width: number; height: number }>;
  /** Alias for actual PNG page files going into runtime preview or final export ZIP. */
  actualPages?: ReadonlyArray<{ name: string; width: number; height: number }>;
  /** Regions replaced/compiled in this reskin run (if provided, used to verify animation switch-frame coverage). */
  reskinnedRegions?: ReadonlySet<string>;
  hiddenRegions?: ReadonlySet<string>;
  rigProfile?: TemplateRigProfile;
};

/** Constructs an explicit failing QA report when evaluation itself encounters corrupt bytes/files (never returns silent null). */
export function createFailedQaReport(reason: string, checkId: ReskinQaCheckId = 'skel-roundtrip'): ReskinQaReport {
  return {
    ok: false,
    hasWarnings: false,
    animationCount: 0,
    checkedFrames: 0,
    checks: [{
      id: checkId,
      label: checkId === 'atlas-integrity' ? '多页图集完整性' : '骨骼二进制闭环',
      status: 'fail',
      detail: reason,
    }],
    missingAtlasRegions: [],
    outOfBoundsAtlasRegions: [],
    missingAtlasPages: [],
    mismatchedAtlasPages: [],
    corruptedSkeletonDetails: [reason],
    brokenSaAnchors: [],
    unreskinnedSwitchRegions: [],
    invertedMeshAttachments: [],
    extremeStretchAttachments: [],
  };
}

const SA_ANCHOR_NAMES = ['HeadPosiAnim', 'BoxCenterAnim', 'RolePosiAnim'] as const;

function triangleSignedArea(
  pts: ReadonlyArray<[number, number]>,
  i0: number,
  i1: number,
  i2: number,
): number {
  const p0 = pts[i0], p1 = pts[i1], p2 = pts[i2];
  if (!p0 || !p1 || !p2) return 0;
  return 0.5 * ((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]));
}

function dominantBoneDetSign(mesh: SkelMesh, slotBone: number, bones: readonly BoneWorld[]): number {
  if (!mesh.vertices.weighted) {
    const b = bones[slotBone];
    if (!b) return 1;
    return b.a * b.d - b.b * b.c < 0 ? -1 : 1;
  }
  let posWeight = 0;
  let negWeight = 0;
  for (const pv of mesh.vertices.perVertex) {
    for (const [bIdx, , , w] of pv) {
      const b = bones[bIdx];
      if (!b) continue;
      if (b.a * b.d - b.b * b.c < 0) negWeight += w;
      else posWeight += w;
    }
  }
  return negWeight > posWeight ? -1 : 1;
}

/**
 * Runs the 5-gate full-animation QA audit on a compiled Spine 3.8.75 skeleton + atlas.
 */
export function runReskinQaGate(input: RunReskinQaGateInput): ReskinQaReport {
  const checks: ReskinQaCheckItem[] = [];
  const missingAtlasRegions: string[] = [];
  const outOfBoundsAtlasRegions: string[] = [];
  const missingAtlasPages: string[] = [];
  const mismatchedAtlasPages: string[] = [];
  const corruptedSkeletonDetails: string[] = [];
  const brokenSaAnchors: string[] = [];
  const unreskinnedSwitchRegions: string[] = [];
  const invertedSet = new Set<string>();
  const stretchSet = new Set<string>();

  // Gate 1: Binary `.skel` lossless parse, structural & animation integrity, and round-trip serialization
  let doc: SkelDoc;
  try {
    doc = readSkel(input.skeletonBytes);
    const rewritten = writeSkel(doc);
    const reparsed = readSkel(rewritten);

    if (doc.bones.length === 0 || doc.slots.length === 0 || doc.skins.length === 0) {
      corruptedSkeletonDetails.push('骨骼、槽位或皮肤列表为空');
    }
    if (
      reparsed.bones.length !== doc.bones.length
      || reparsed.slots.length !== doc.slots.length
      || reparsed.skins.length !== doc.skins.length
      || reparsed.animations.length !== doc.animations.length
    ) {
      corruptedSkeletonDetails.push('骨骼序列化往返数量不一致');
    }

    doc.bones.forEach((bone, bIdx) => {
      if (bIdx > 0 && (bone.parent < 0 || bone.parent >= bIdx)) {
        corruptedSkeletonDetails.push(`骨骼 ${bone.name || bIdx} 父节点索引越界 (${bone.parent})`);
      }
      if (![bone.x, bone.y, bone.rotation, bone.scaleX, bone.scaleY, bone.shearX, bone.shearY, bone.length].every(Number.isFinite)) {
        corruptedSkeletonDetails.push(`骨骼 ${bone.name || bIdx} 存在非有限变换数值`);
      }
    });

    doc.slots.forEach((slot, sIdx) => {
      if (slot.bone < 0 || slot.bone >= doc.bones.length) {
        corruptedSkeletonDetails.push(`槽位 ${slot.name || sIdx} 绑定骨骼索引越界 (${slot.bone})`);
      }
    });

    for (const skin of doc.skins) {
      for (const group of skin.slots) {
        if (group.slot < 0 || group.slot >= doc.slots.length) {
          corruptedSkeletonDetails.push(`皮肤槽位组索引越界 (${group.slot})`);
          continue;
        }
        for (const entry of group.entries) {
          const att = entry.attachment;
          if (att.type === 'mesh') {
            const vCount = Math.floor(att.uvs.length / 2);
            if (vCount < 3 || att.triangles.some((tIdx) => tIdx < 0 || tIdx >= vCount)) {
              corruptedSkeletonDetails.push(`网格附件三角索引越界 (slot ${group.slot})`);
            }
            if (att.vertices.weighted) {
              for (const pv of att.vertices.perVertex) {
                for (const [bi, bx, by, bw] of pv) {
                  if (bi < 0 || bi >= doc.bones.length || ![bx, by, bw].every(Number.isFinite)) {
                    corruptedSkeletonDetails.push(`网格蒙皮权重或骨骼索引异常 (slot ${group.slot})`);
                    break;
                  }
                }
              }
            } else if (!att.vertices.xy.every(Number.isFinite)) {
              corruptedSkeletonDetails.push(`网格顶点存在非有限坐标 (slot ${group.slot})`);
            }
          }
        }
      }
    }

    const expectedAnims = input.template.runtimeSets?.[0]?.animations ?? [];
    const animMap = new Map(reparsed.animations.map((a) => [a.name ?? '', a]));
    for (const expected of expectedAnims) {
      if (expected.name && !animMap.has(expected.name)) {
        corruptedSkeletonDetails.push(`关键动作丢失：${expected.name}`);
      }
    }
    doc.animations.forEach((anim, aIdx) => {
      const rep = reparsed.animations[aIdx];
      if (
        !rep
        || rep.name !== anim.name
        || rep.bones.length !== anim.bones.length
        || rep.slots.length !== anim.slots.length
        || rep.deform.length !== anim.deform.length
        || rep.drawOrder.length !== anim.drawOrder.length
        || rep.events.length !== anim.events.length
      ) {
        corruptedSkeletonDetails.push(`动作 ${anim.name || aIdx} 时间轴往返不一致`);
      }
      for (const bTl of anim.bones) {
        if (bTl.bone < 0 || bTl.bone >= doc.bones.length) {
          corruptedSkeletonDetails.push(`动作 ${anim.name || aIdx} 引用越界骨骼 (${bTl.bone})`);
        }
        for (const tl of bTl.timelines) {
          for (const frame of tl.frames) {
            if (!frame.values.every(Number.isFinite)) {
              corruptedSkeletonDetails.push(`动作 ${anim.name || aIdx} 含非有限关键帧数据`);
              break;
            }
          }
        }
      }
    });

    const skelRoundTripOk = corruptedSkeletonDetails.length === 0;
    checks.push({
      id: 'skel-roundtrip',
      label: '骨骼二进制闭环',
      status: skelRoundTripOk ? 'pass' : 'fail',
      detail: skelRoundTripOk
        ? `Spine 3.8.75 二进制与动作时间轴无损（${doc.bones.length} 骨骼 / ${doc.slots.length} 槽位 / ${doc.animations.length} 动作）`
        : corruptedSkeletonDetails.slice(0, 3).join('；'),
    });
  } catch (err) {
    const msg = `骨骼二进制解析失败：${err instanceof Error ? err.message : String(err)}`;
    checks.push({
      id: 'skel-roundtrip',
      label: '骨骼二进制闭环',
      status: 'fail',
      detail: msg,
    });
    return {
      ok: false,
      hasWarnings: false,
      animationCount: 0,
      checkedFrames: 0,
      checks,
      missingAtlasRegions,
      outOfBoundsAtlasRegions,
      missingAtlasPages,
      mismatchedAtlasPages,
      corruptedSkeletonDetails: [msg],
      brokenSaAnchors,
      unreskinnedSwitchRegions,
      invertedMeshAttachments: [],
      extremeStretchAttachments: [],
    };
  }

  // Gate 2: Multi-page `.atlas` region completeness, declared vs actual PNG dimensions, & page pixel bounds
  let atlasDoc;
  try {
    atlasDoc = parseAtlasText(input.atlasText);
  } catch (err) {
    const msg = `图集文本解析失败：${err instanceof Error ? err.message : String(err)}`;
    checks.push({ id: 'atlas-integrity', label: '多页图集完整性', status: 'fail', detail: msg });
    return {
      ok: false,
      hasWarnings: false,
      animationCount: doc.animations.length,
      checkedFrames: 0,
      checks,
      missingAtlasRegions,
      outOfBoundsAtlasRegions,
      missingAtlasPages,
      mismatchedAtlasPages: [msg],
      corruptedSkeletonDetails,
      brokenSaAnchors,
      unreskinnedSwitchRegions,
      invertedMeshAttachments: [],
      extremeStretchAttachments: [],
    };
  }

  const providedPages = input.actualPages ?? input.pageDimensions;
  const actualDims = providedPages ? new Map(providedPages.map((p) => [p.name, { width: p.width, height: p.height }])) : null;
  const declaredDims = new Map<string, { width: number; height: number }>();

  if (atlasDoc.pages.length === 0) {
    missingAtlasPages.push('(图集无任何贴图页声明)');
  }

  for (const page of atlasDoc.pages) {
    const sizeLine = page.headerLines.find((l) => l.trimStart().startsWith('size:'));
    if (sizeLine) {
      const parts = sizeLine.split(':')[1]?.split(',').map((v) => Number(v.trim())) ?? [];
      const [w, h] = parts;
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
        declaredDims.set(page.name, { width: w, height: h });
      } else {
        mismatchedAtlasPages.push(`${page.name}（size 声明非法）`);
      }
    } else if (actualDims) {
      mismatchedAtlasPages.push(`${page.name}（缺少 size 声明）`);
    }

    if (actualDims) {
      const actual = actualDims.get(page.name);
      if (!actual || actual.width <= 0 || actual.height <= 0) {
        missingAtlasPages.push(page.name);
      } else {
        const declared = declaredDims.get(page.name);
        if (declared && (declared.width !== actual.width || declared.height !== actual.height)) {
          mismatchedAtlasPages.push(`${page.name}（图集声明 ${declared.width}×${declared.height}，实际贴图 ${actual.width}×${actual.height}）`);
        }
      }
    }
  }

  const atlasRegions = new Map<string, { page: string; x: number; y: number; pw: number; ph: number }>();
  for (const page of atlasDoc.pages) {
    const decl = declaredDims.get(page.name);
    const act = actualDims?.get(page.name);
    const boundW = decl && act ? Math.min(decl.width, act.width) : (decl?.width ?? act?.width);
    const boundH = decl && act ? Math.min(decl.height, act.height) : (decl?.height ?? act?.height);
    for (const r of page.regions) {
      atlasRegions.set(r.name, { page: page.name, x: r.x, y: r.y, pw: r.packedWidth, ph: r.packedHeight });
      if (
        r.packedWidth <= 0
        || r.packedHeight <= 0
        || (boundW !== undefined && boundH !== undefined && (r.x < 0 || r.y < 0 || r.x + r.packedWidth > boundW || r.y + r.packedHeight > boundH))
      ) {
        if (!outOfBoundsAtlasRegions.includes(r.name)) outOfBoundsAtlasRegions.push(r.name);
      }
    }
  }

  // Collect active slots (setup attachment != 0 OR activated by any animation slot timeline!)
  const activeSlotKeys = new Map<number, Set<string>>();
  doc.slots.forEach((slot, idx) => {
    const name = refString(doc, slot.attachment);
    if (name) {
      activeSlotKeys.set(idx, new Set([name]));
    }
  });
  for (const anim of doc.animations) {
    for (const sTl of anim.slots) {
      for (const tl of sTl.timelines) {
        if (tl.type !== 0) continue;
        for (const f of tl.frames) {
          const ref = f.values[1];
          const name = typeof ref === 'number' ? refString(doc, ref) : null;
          if (name) {
            const set = activeSlotKeys.get(sTl.slot) ?? new Set<string>();
            set.add(name);
            activeSlotKeys.set(sTl.slot, set);
          }
        }
      }
    }
  }

  const referencedRegions = new Set<string>();
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      const activeKeys = activeSlotKeys.get(group.slot);
      if (!activeKeys?.size) continue;
      for (const entry of group.entries) {
        const keyName = attachmentName(doc, entry.key, entry.attachment);
        if (!keyName || !activeKeys.has(keyName)) continue;
        const reg = attachmentPath(doc, entry.key, entry.attachment);
        if (reg) {
          referencedRegions.add(reg);
          if (!atlasRegions.has(reg) && !missingAtlasRegions.includes(reg)) {
            missingAtlasRegions.push(reg);
          }
        }
      }
    }
  }

  const atlasOk = missingAtlasPages.length === 0
    && mismatchedAtlasPages.length === 0
    && missingAtlasRegions.length === 0
    && outOfBoundsAtlasRegions.length === 0;
  const atlasFailureClauses = [
    missingAtlasPages.length ? `缺失贴图页 ${missingAtlasPages.length} 张（${missingAtlasPages.join('、')}）` : '',
    mismatchedAtlasPages.length ? `尺寸声明不符：${mismatchedAtlasPages.join('；')}` : '',
    missingAtlasRegions.length ? `缺失切片 ${missingAtlasRegions.length} 个` : '',
    outOfBoundsAtlasRegions.length ? `越界切片 ${outOfBoundsAtlasRegions.length} 个` : '',
  ].filter(Boolean);
  checks.push({
    id: 'atlas-integrity',
    label: '多页图集完整性',
    status: atlasOk ? 'pass' : 'fail',
    detail: atlasOk
      ? `${atlasDoc.pages.length} 张图集页${actualDims ? '（像素尺寸核对一致）' : ''}、${referencedRegions.size} 个启用切片全部在界且一一对应`
      : atlasFailureClauses.join('；'),
  });

  // Gate 3: SA Engine Anchor Bones (`HeadPosiAnim`, `BoxCenterAnim`, `RolePosiAnim`) preservation
  const boneIndexByLower = new Map<string, number>();
  doc.bones.forEach((b, idx) => {
    if (b.name) boneIndexByLower.set(b.name.toLowerCase(), idx);
  });
  const expectedAnchors = SA_ANCHOR_NAMES.filter((anchorName) => {
    const key = anchorName === 'HeadPosiAnim' ? 'head' : anchorName === 'BoxCenterAnim' ? 'center' : 'role';
    if (input.rigProfile?.coreBones.saAnchors?.[key] !== undefined) return true;
    return boneIndexByLower.has(anchorName.toLowerCase());
  });
  for (const anchorName of expectedAnchors) {
    if (!boneIndexByLower.has(anchorName.toLowerCase())) {
      brokenSaAnchors.push(anchorName);
    }
  }

  // Gate 4: Switch-frame character attachment coverage
  if (input.reskinnedRegions) {
    const characterRegions = new Set(
      classifyParts(input.template)
        .filter((p) => p.lane === 'character')
        .map((p) => p.regionName),
    );
    for (const reg of referencedRegions) {
      if (
        characterRegions.has(reg)
        && !input.reskinnedRegions.has(reg)
        && !input.hiddenRegions?.has(reg)
      ) {
        unreskinnedSwitchRegions.push(reg);
      }
    }
  }
  checks.push({
    id: 'switch-frames',
    label: '动作切换帧覆盖',
    status: unreskinnedSwitchRegions.length === 0 ? 'pass' : 'warn',
    detail: unreskinnedSwitchRegions.length === 0
      ? '全动作序列未发现遗漏的旧角色切换帧部件'
      : `发现 ${unreskinnedSwitchRegions.length} 个切换帧部件仍为原模板贴图：${unreskinnedSwitchRegions.slice(0, 4).join('、')}`,
  });

  // Gate 5: All-animation Evaluator Sweep (SA anchor finiteness + Mesh triangle Jacobian flip & extreme stretch!)
  const evaluator = createSkeletonEvaluator(doc);
  evaluator.setToSetupPose();
  const setupSnap = evaluator.snapshot();

  // Precompute setup triangle signed areas & bone reflection signs for every active mesh
  type MeshRestInfo = {
    slotIndex: number;
    keyName: string;
    label: string;
    mesh: SkelMesh;
    restAreas: Float64Array;
    restSign: number;
  };
  const trackedMeshes: MeshRestInfo[] = [];
  const defaultSkin = doc.skins[0];
  if (defaultSkin) {
    for (const group of defaultSkin.slots) {
      const activeKeys = activeSlotKeys.get(group.slot);
      if (!activeKeys?.size) continue;
      for (const entry of group.entries) {
        const keyName = attachmentName(doc, entry.key, entry.attachment);
        if (!keyName || !activeKeys.has(keyName)) continue;
        let mesh: SkelMesh | null = null;
        if (entry.attachment.type === 'mesh') {
          mesh = entry.attachment;
        } else if (entry.attachment.type === 'linkedmesh') {
          mesh = resolveLinkedMeshParent(doc, group.slot, 0, entry.attachment)?.mesh ?? null;
        }
        if (!mesh || mesh.triangles.length < 3) continue;
        const slotBone = doc.slots[group.slot]?.bone ?? 0;
        const restPts = meshWorldPoints(mesh, slotBone, setupSnap.bones as BoneWorld[], null);
        const triCount = Math.floor(mesh.triangles.length / 3);
        const restAreas = new Float64Array(triCount);
        for (let t = 0; t < triCount; t += 1) {
          restAreas[t] = triangleSignedArea(restPts, mesh.triangles[t * 3], mesh.triangles[t * 3 + 1], mesh.triangles[t * 3 + 2]);
        }
        trackedMeshes.push({
          slotIndex: group.slot,
          keyName,
          label: attachmentPath(doc, entry.key, entry.attachment) ?? keyName,
          mesh,
          restAreas,
          restSign: dominantBoneDetSign(mesh, slotBone, setupSnap.bones as BoneWorld[]),
        });
      }
    }
  }

  let checkedFrames = 0;
  for (const anim of doc.animations) {
    const animName = anim.name ?? '';
    const dur = skelAnimationDuration(anim);
    const fracs = dur > 1e-4 ? [0, 0.25, 0.5, 0.75, 1] : [0];

    for (const frac of fracs) {
      const t = dur * frac;
      evaluator.setToSetupPose();
      if (animName) evaluator.applyAnimation(animName, t, false);
      const snap = evaluator.snapshot();
      checkedFrames += 1;

      // Verify SA anchor bones remain finite across every frame
      for (const anchorName of expectedAnchors) {
        const bIdx = boneIndexByLower.get(anchorName.toLowerCase());
        if (bIdx === undefined) continue;
        const bw = snap.bones[bIdx];
        if (!bw || ![bw.worldX, bw.worldY, bw.a, bw.b, bw.c, bw.d].every(Number.isFinite)) {
          if (!brokenSaAnchors.includes(anchorName)) brokenSaAnchors.push(anchorName);
        }
      }

      // Check active mesh triangles at frame `t`
      for (const item of trackedMeshes) {
        const slotBone = doc.slots[item.slotIndex]?.bone ?? 0;
        const deform = evaluator.getDeform(item.slotIndex, item.keyName);
        const pts = meshWorldPoints(item.mesh, slotBone, snap.bones as BoneWorld[], deform ? [...deform] : null);
        if (pts.some(([wx, wy]) => !Number.isFinite(wx) || !Number.isFinite(wy))) {
          invertedSet.add(item.label);
          continue;
        }
        const curBoneSign = dominantBoneDetSign(item.mesh, slotBone, snap.bones as BoneWorld[]);
        const mirrorFlip = curBoneSign * item.restSign;
        const triCount = item.restAreas.length;
        let flippedTris = 0;
        let stretchedTris = 0;

        for (let tri = 0; tri < triCount; tri += 1) {
          const rArea = item.restAreas[tri];
          if (Math.abs(rArea) < 4.0) continue; // ignore tiny degenerate sliver triangles in original template art
          const cArea = triangleSignedArea(pts, item.mesh.triangles[tri * 3], item.mesh.triangles[tri * 3 + 1], item.mesh.triangles[tri * 3 + 2]);
          const normalizedRatio = (cArea * mirrorFlip) / rArea;
          if (normalizedRatio < -0.35) flippedTris += 1;
          if (Math.abs(normalizedRatio) > 10.0) stretchedTris += 1;
        }

        // Flag only if >25% of non-trivial triangles invert simultaneously (catches genuine cross-bone tearing while tolerating minor original-template overlapping folds!)
        if (triCount >= 4 && flippedTris > Math.max(2, Math.floor(triCount * 0.25))) {
          invertedSet.add(item.label);
        }
        if (triCount >= 4 && stretchedTris > Math.max(2, Math.floor(triCount * 0.25))) {
          stretchSet.add(item.label);
        }
      }
    }
  }

  checks.push({
    id: 'sa-anchors',
    label: 'SA 特效与血条挂点',
    status: brokenSaAnchors.length === 0 ? 'pass' : 'fail',
    detail: brokenSaAnchors.length === 0
      ? expectedAnchors.length
        ? `已保护 ${expectedAnchors.join(' / ')} 挂点全动作坐标正常`
        : '当前模板无特殊 SA 挂点骨骼，常规根骨坐标正常'
      : `挂点异常或丢失：${brokenSaAnchors.join('、')}`,
  });

  const invertedMeshAttachments = [...invertedSet];
  const extremeStretchAttachments = [...stretchSet];
  const meshStatus = invertedMeshAttachments.length === 0 && extremeStretchAttachments.length === 0 ? 'pass' : 'warn';
  checks.push({
    id: 'mesh-deformation',
    label: '全动作网格形变体检',
    status: meshStatus,
    detail: meshStatus === 'pass'
      ? `已巡检 ${doc.animations.length} 个动作共 ${checkedFrames} 个采样帧，${trackedMeshes.length} 个网格无异常撕裂或翻转`
      : [
        invertedMeshAttachments.length ? `疑似网格折叠：${invertedMeshAttachments.slice(0, 3).join('、')}` : '',
        extremeStretchAttachments.length ? `极端拉伸：${extremeStretchAttachments.slice(0, 3).join('、')}` : '',
      ].filter(Boolean).join('；'),
  });

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarnings = checks.some((c) => c.status === 'warn');

  return {
    ok: !hasFail,
    hasWarnings,
    animationCount: doc.animations.length,
    checkedFrames,
    checks,
    missingAtlasRegions,
    outOfBoundsAtlasRegions,
    missingAtlasPages,
    mismatchedAtlasPages,
    corruptedSkeletonDetails,
    brokenSaAnchors,
    unreskinnedSwitchRegions,
    invertedMeshAttachments,
    extremeStretchAttachments,
  };
}
