// Pure skeleton-topology detector for built-in multi-bone animated cloth chains (sashes, ribbons,
// skirts, hems, capes) across any Spine 3.8 template — zero hardcoded template IDs, no DOM.
import type { StaticTemplate } from '../../template-index/staticTemplateContracts.ts';
import { refString, type SkelDoc, type SkelMesh } from '../skel/codec.ts';
import { setupWorldTransforms, type BoneWorld } from '../skel/pose.ts';
import { isExtremityForOutsideGrowth, isHead, isJointAnchor, isOrnament } from './bodyParts.ts';
import { classifyParts } from './classify.ts';
import { attachmentName, type PoseFrame } from './poseGeometry.ts';
import { attachmentPath } from './weaponSkeleton.ts';

export type ClothChainInfo = {
  regionName: string;
  slotIndex: number;
  /** Bone indices ordered strictly root-to-tip. */
  bones: number[];
  side: 'left' | 'right' | 'center';
  rootWorld: [number, number];
  tipWorld: [number, number];
  /** Normalized world-space unit vector from `rootWorld` toward `tipWorld`. */
  direction: [number, number];
};

/** Limb, torso, shoulder armor, and rigid waistband patterns excluded from flowing cloth chains. */
const LIMB_TORSO_BELT_NAME = /(?:^|[_/\d])(?:(?:zuo|you|z|y|l|r)?(?:da|shang|xiao|qian)?bi\d*|arm\d*|forearm\d*|uparm\d*|wan\d*|(?:zuo|you|z|y|l|r)?(?:da|xiao)?tui(?!jia)\d*|(?:zuo|you|z|y|l|r)?jiao\d*|thigh\d*|shin\d*|calf\d*|leg\d*|shenti\d*|xiashen\d*|shangshen\d*|qugan\d*|torso\d*|chest\d*|body\d*|xiongjia\d*|xiojia\d*|jianjia\d*|shoulder\d*|pauldron\d*|yaodai\d*|yaojia\d*|yaoshi\d*|yaofeng\d*|pidai\d*|belt\d*|waistband\d*)(?:$|[_/\d])/iu;

/** Flowing cloth names that override compound prefixes (e.g. `dz_shentixiabai`, `z_yaopiaodai1`). */
const CLOTH_OVERRIDE_NAME = /xiabai|qunbai|pifeng|piaodai|doupeng|qun\d|houdai|qiandai|dangjia|dangbu|houjia/iu;

const REVIEWED_NON_CLOTH_LABEL = /\b(?:HEAD|HAND|FOOT|BOOT|SHOE|FOREARM|UP-ARM|ARM|THIGH|SHIN|LEG|TORSO|CHEST|BODY|BELT|SHOULDER|SHLDR|WEAPON)\b/iu;
const REVIEWED_CLOTH_LABEL = /\b(?:SASH|RIBBON|SKIRT|HEM|CAPE|SLEEVE)\b/iu;

const SIDE_THRESHOLD = 0.15;

function isExcludedByName(name: string | null | undefined): boolean {
  if (!name) return false;
  const base = name.split('/').at(-1) ?? name;
  if (CLOTH_OVERRIDE_NAME.test(base)) return false;
  return LIMB_TORSO_BELT_NAME.test(base);
}

function isWorldUsable(bone: BoneWorld | undefined): bone is BoneWorld {
  if (!bone) return false;
  const det = bone.a * bone.d - bone.b * bone.c;
  return Number.isFinite(det) && Math.abs(det) > 1e-4;
}

/**
 * Extracts the primary root-to-tip multi-bone chain (>= 2 bones) driving a weighted `SkelMesh`,
 * plus its share of total mesh vertex weight. Prepends an upstream sibling root anchor when present
 * (e.g. a hip-attached waist bone sharing the same pelvis parent directly upstream of the chain root).
 */
export function extractMeshBoneChain(
  doc: SkelDoc,
  mesh: SkelMesh,
  world: readonly BoneWorld[],
  hasAnchorDesc?: Uint8Array,
): { bones: number[]; weightShare: number } | null {
  if (!mesh.vertices.weighted || !mesh.vertices.perVertex.length) return null;
  const weightSum = new Map<number, number>();
  let totalWeight = 0;
  for (const list of mesh.vertices.perVertex) {
    for (const [bone, , , weight] of list) {
      if (bone < 0 || bone >= doc.bones.length || weight <= 1e-4) continue;
      weightSum.set(bone, (weightSum.get(bone) ?? 0) + weight);
      totalWeight += weight;
    }
  }
  const boneIds = [...weightSum.keys()];
  if (boneIds.length < 2 || totalWeight <= 0) return null;

  const boneSet = new Set(boneIds);
  const children = new Map<number, number[]>();
  for (const bone of boneIds) {
    const parent = doc.bones[bone].parent;
    if (boneSet.has(parent)) {
      const list = children.get(parent);
      if (list) list.push(bone);
      else children.set(parent, [bone]);
    }
  }

  const roots = boneIds.filter((bone) => !boneSet.has(doc.bones[bone].parent));
  const chainScore = (path: number[]) => path.reduce((sum, b) => sum + (weightSum.get(b) ?? 0), 0);
  const longestFrom = (bone: number): number[] => {
    const kids = children.get(bone);
    if (!kids?.length) return [bone];
    let best: number[] = [bone];
    let bestScore = -1;
    for (const kid of kids) {
      const candidate = [bone, ...longestFrom(kid)];
      const score = chainScore(candidate);
      if (candidate.length > best.length || (candidate.length === best.length && score > bestScore)) {
        best = candidate;
        bestScore = score;
      }
    }
    return best;
  };

  let best: number[] = [];
  let bestScore = -1;
  for (const root of roots) {
    const candidate = longestFrom(root);
    const score = chainScore(candidate);
    if (candidate.length > best.length || (candidate.length === best.length && score > bestScore)) {
      best = candidate;
      bestScore = score;
    }
  }
  if (best.length < 2) return null;

  // Check for an upstream sibling anchor weighted on the same mesh (sharing the exact parent of `best[0]`,
  // lying just upstream opposite `best[0] -> best[1]`, with no child branch of its own in this mesh).
  let chain = best.slice();
  const rootParent = doc.bones[chain[0]].parent;
  if (rootParent >= 0 && (!hasAnchorDesc || !hasAnchorDesc[chain[0]]) && isWorldUsable(world[chain[0]]) && isWorldUsable(world[chain[1]])) {
    const p0 = world[chain[0]], p1 = world[chain[1]];
    const dx = p1.worldX - p0.worldX, dy = p1.worldY - p0.worldY;
    const segLen = Math.hypot(dx, dy);
    if (segLen > 1e-3) {
      let bestSibling = -1;
      let bestDist = Infinity;
      for (const candidate of boneIds) {
        if (chain.includes(candidate)) continue;
        if (doc.bones[candidate].parent !== rootParent) continue;
        if (hasAnchorDesc && hasAnchorDesc[candidate]) continue;
        if (children.get(candidate)?.length) continue;
        const ps = world[candidate];
        if (!isWorldUsable(ps)) continue;
        const sx = ps.worldX - p0.worldX, sy = ps.worldY - p0.worldY;
        const dist = Math.hypot(sx, sy);
        if (dist <= segLen * 1.2 && sx * dx + sy * dy <= 1e-3 && dist < bestDist) {
          bestDist = dist;
          bestSibling = candidate;
        }
      }
      if (bestSibling >= 0) chain = [bestSibling, ...chain];
    }
  }

  if (!chain.every((bone) => isWorldUsable(world[bone]))) return null;
  const weightShare = chainScore(chain) / totalWeight;
  return { bones: chain, weightShare };
}

/** Max depth of unweighted descendant bones strictly below `bone` in the skeleton tree. */
function maxExternalDescendantDepth(bone: number, boneChildren: number[][], weightedSet: Set<number>): number {
  let maxDepth = 0;
  for (const child of boneChildren[bone]) {
    if (weightedSet.has(child)) continue;
    const sub = 1 + maxExternalDescendantDepth(child, boneChildren, weightedSet);
    if (sub > maxDepth) maxDepth = sub;
  }
  return maxDepth;
}

/**
 * Pure skeleton-topology detection of built-in multi-bone animated cloth chains (skirts, sashes,
 * ribbons, hems, capes) on `template` + `doc`. Works identically with an idle `PoseFrame` or setup pose.
 */
export function detectClothChains(
  template: StaticTemplate,
  doc: SkelDoc,
  frame?: Pick<PoseFrame, 'bones' | 'worldToImage' | 'active'>,
): ClothChainInfo[] {
  const defaultSkin = doc.skins[0];
  if (!defaultSkin || doc.bones.length < 2) return [];

  const world = frame?.bones ?? setupWorldTransforms(doc);

  // When a calibrated `TemplateRigProfile` is available, read its enabled soft chains directly (zero regex blind-guessing!).
  const rigChains = template.custom?.rigProfile?.softChains;
  if (rigChains) {
    const out: ClothChainInfo[] = [];
    for (const sc of rigChains) {
      if (!sc.enabled || sc.kind === 'tail' || sc.kind === 'hair' || sc.bones.length < 2) continue;
      const rootW = world[sc.bones[0]];
      const tipBone = sc.bones[sc.bones.length - 1];
      const tipW = world[tipBone];
      if (!isWorldUsable(rootW) || !isWorldUsable(tipW)) continue;
      const rootWorld: [number, number] = [rootW.worldX, rootW.worldY];
      let tipWorld: [number, number] = [tipW.worldX, tipW.worldY];
      let dx = tipWorld[0] - rootWorld[0];
      let dy = tipWorld[1] - rootWorld[1];
      let len = Math.hypot(dx, dy);
      if (len < 1e-4) {
        const tipLen = Math.max(1, doc.bones[tipBone].length);
        dx = tipW.a * tipLen;
        dy = tipW.c * tipLen;
        tipWorld = [tipW.worldX + dx, tipW.worldY + dy];
        len = Math.hypot(dx, dy) || 1;
      }
      const direction: [number, number] = [dx / len, dy / len];
      for (const regionName of sc.regions) {
        out.push({
          regionName,
          slotIndex: sc.slotIndex,
          bones: sc.bones.slice(),
          side: sc.side,
          rootWorld,
          tipWorld,
          direction,
        });
      }
    }
    return out.sort((a, b) => a.slotIndex - b.slotIndex);
  }
  const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
  const reviewedLabels = template.custom?.labels;

  const boneChildren: number[][] = Array.from({ length: doc.bones.length }, () => []);
  doc.bones.forEach((bone, index) => {
    if (bone.parent >= 0 && bone.parent < doc.bones.length) boneChildren[bone.parent].push(index);
  });

  // Mark bones carrying head, joint-anchor (hands/feet/beards), or weapon attachments and propagate up to ancestors.
  const headBones = new Set<number>();
  const anchorBones = new Set<number>();
  for (const group of defaultSkin.slots) {
    const slotBone = doc.slots[group.slot]?.bone;
    if (slotBone === undefined || slotBone < 0 || slotBone >= doc.bones.length) continue;
    for (const entry of group.entries) {
      const att = entry.attachment;
      if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
      const region = attachmentPath(doc, entry.key, att);
      if (!region) continue;
      const lane = lanes.get(region);
      if (isHead(template, region)) {
        headBones.add(slotBone);
        anchorBones.add(slotBone);
      } else if (lane === 'weapon' || isJointAnchor(template, region)) {
        anchorBones.add(slotBone);
      }
    }
  }

  const hasAnchorDesc = new Uint8Array(doc.bones.length);
  const visitedAnchor = new Uint8Array(doc.bones.length);
  const markAnchorDesc = (bone: number): boolean => {
    if (visitedAnchor[bone]) return hasAnchorDesc[bone] === 1;
    visitedAnchor[bone] = 1;
    let found = anchorBones.has(bone);
    for (const child of boneChildren[bone]) {
      if (markAnchorDesc(child)) found = true;
    }
    hasAnchorDesc[bone] = found ? 1 : 0;
    return found;
  };
  for (let i = 0; i < doc.bones.length; i += 1) markAnchorDesc(i);

  const isOnHeadSubtree = (bone: number): boolean => {
    for (let at = bone, guard = 0; at >= 0 && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
      if (headBones.has(at)) return true;
    }
    return false;
  };

  // Horizontal coordinate projection: image X when `frame` is given, Spine world X in setup pose (+X is right in both).
  const horizX = (wx: number, wy: number): number => (
    frame ? frame.worldToImage[0] * wx + frame.worldToImage[2] * wy + frame.worldToImage[4] : wx
  );

  // Character horizontal center & half-span from spine/torso bones (head -> root) and all character-lane slot bones.
  const activeBySlot = frame ? new Map(frame.active.map((entry) => [entry.slot, entry.attachment])) : null;
  const spineXs: number[] = [];
  for (const hb of headBones) {
    for (let at = hb, guard = 0; at > 0 && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
      if (isWorldUsable(world[at])) spineXs.push(horizX(world[at].worldX, world[at].worldY));
    }
  }
  const charXs: number[] = [];
  for (const group of defaultSkin.slots) {
    const slot = doc.slots[group.slot];
    if (!slot || !isWorldUsable(world[slot.bone])) continue;
    const wantedName = activeBySlot ? activeBySlot.get(group.slot) : refString(doc, slot.attachment);
    for (const entry of group.entries) {
      if (wantedName && attachmentName(doc, entry.key, entry.attachment) !== wantedName) continue;
      const region = attachmentPath(doc, entry.key, entry.attachment);
      if (region && lanes.get(region) === 'character') {
        charXs.push(horizX(world[slot.bone].worldX, world[slot.bone].worldY));
        break;
      }
    }
  }
  const minCharX = charXs.length ? Math.min(...charXs) : 0;
  const maxCharX = charXs.length ? Math.max(...charXs) : 0;
  const centerX = spineXs.length
    ? spineXs.reduce((sum, x) => sum + x, 0) / spineXs.length
    : (minCharX + maxCharX) / 2;
  const halfSpan = Math.max(frame ? 40 : 12, (maxCharX - minCharX) / 2);

  // Inspect character-lane weighted meshes (preferring active idle attachments when `frame` is supplied,
  // or each slot's setup attachment when `frame` is omitted).
  const byRegion = new Map<string, ClothChainInfo>();

  for (const group of defaultSkin.slots) {
    const slot = doc.slots[group.slot];
    if (!slot) continue;
    const slotName = slot.name ?? '';
    if (isOnHeadSubtree(slot.bone)) continue;

    const activeName = activeBySlot ? activeBySlot.get(group.slot) : undefined;
    const defaultName = !activeBySlot ? refString(doc, slot.attachment) : undefined;
    const entries = activeBySlot
      ? group.entries.filter((entry) => activeName !== undefined && attachmentName(doc, entry.key, entry.attachment) === activeName)
      : defaultName
        ? group.entries.filter((entry) => attachmentName(doc, entry.key, entry.attachment) === defaultName)
        : group.entries;

    for (const entry of entries) {
      const att = entry.attachment;
      if (att.type !== 'mesh' || !att.vertices.weighted) continue;
      const regionName = attachmentPath(doc, entry.key, att);
      if (!regionName || lanes.get(regionName) !== 'character') continue;
      if (isHead(template, regionName) || isJointAnchor(template, regionName) || isOrnament(template, regionName)) continue;
      if (isExtremityForOutsideGrowth(template, regionName)) continue;

      const reviewed = reviewedLabels?.[regionName];
      if (reviewed) {
        if (REVIEWED_NON_CLOTH_LABEL.test(reviewed) && !REVIEWED_CLOTH_LABEL.test(reviewed)) continue;
      } else if (isExcludedByName(regionName) || isExcludedByName(slotName)) {
        continue;
      }

      const extracted = extractMeshBoneChain(doc, att, world, hasAnchorDesc);
      if (!extracted) continue;
      const { bones } = extracted;

      // Tip bone must NOT carry a head/hand/foot/weapon descendant (eliminates arms, legs, and torso spine).
      const tipBone = bones[bones.length - 1];
      if (hasAnchorDesc[tipBone]) continue;

      // Require at least 2 free-hanging non-anchor bones in the chain (eliminates rigid belts/waistbands bridged across hip).
      let freeStart = 0;
      while (freeStart < bones.length && hasAnchorDesc[bones[freeStart]]) freeStart += 1;
      const freeChain = bones.slice(freeStart);
      if (freeChain.length < 2) continue;
      if (isOnHeadSubtree(freeChain[0])) continue;

      // Reject short 2-bone connector hubs that sit atop a deeper unweighted bone chain (>= 2 levels below tip).
      const weightedSet = new Set<number>();
      for (const list of att.vertices.perVertex) for (const [b, , , w] of list) if (w > 1e-4) weightedSet.add(b);
      if (freeChain.length === 2 && maxExternalDescendantDepth(tipBone, boneChildren, weightedSet) >= 2) continue;

      const rootW = world[bones[0]];
      const tipW = world[tipBone];
      const rootWorld: [number, number] = [rootW.worldX, rootW.worldY];
      let tipWorld: [number, number] = [tipW.worldX, tipW.worldY];
      let dx = tipWorld[0] - rootWorld[0];
      let dy = tipWorld[1] - rootWorld[1];
      let len = Math.hypot(dx, dy);
      if (len < 1e-4) {
        const tipLen = Math.max(1, doc.bones[tipBone].length);
        dx = tipW.a * tipLen;
        dy = tipW.c * tipLen;
        tipWorld = [tipW.worldX + dx, tipW.worldY + dy];
        len = Math.hypot(dx, dy) || 1;
      }
      const direction: [number, number] = [dx / len, dy / len];

      const rootX = horizX(rootWorld[0], rootWorld[1]);
      const tipX = horizX(tipWorld[0], tipWorld[1]);
      const weightedX = (rootX + tipX * 2) / 3;
      const rel = (weightedX - centerX) / halfSpan;
      const side: ClothChainInfo['side'] = rel < -SIDE_THRESHOLD ? 'left' : rel > SIDE_THRESHOLD ? 'right' : 'center';

      const info: ClothChainInfo = { regionName, slotIndex: group.slot, bones, side, rootWorld, tipWorld, direction };
      const prev = byRegion.get(regionName);
      if (!prev || info.bones.length > prev.bones.length) byRegion.set(regionName, info);
    }
  }

  return [...byRegion.values()].sort((a, b) => a.slotIndex - b.slotIndex);
}

/** True when the template has at least one side-hanging cloth chain (`'left'`/`'right'`) or `>= 2` cloth chains overall. */
export function hasSideClothChains(chains: readonly ClothChainInfo[]): boolean {
  return chains.length >= 2 || chains.some((chain) => chain.side === 'left' || chain.side === 'right');
}

/** Region-name set for all detected cloth chains (e.g. for soft silhouette clamping). */
export function clothChainRegions(chains: readonly ClothChainInfo[]): Set<string> {
  return new Set(chains.map((chain) => chain.regionName));
}
