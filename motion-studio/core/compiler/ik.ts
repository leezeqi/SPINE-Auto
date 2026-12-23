// Analytic 2-bone IK solver baked directly into Spine FK rotate deltas.
import type { SkelDoc } from '../skel/codec.ts';
import type { BonePoseLocal } from '../skel/timeline.ts';
import { evaluateBoneWorldSingle, evaluateWorldTransforms, worldAngleToLocalRotateDelta } from '../skel/timeline.ts';

const RAD_TO_DEG = 180 / Math.PI;

/**
 * Solves 2-bone IK in world space for upper -> lower -> end effector, writing back FK rotate deltas
 * into `locals`. Safe against full extension, zero length, and degenerate parent scales.
 */
export function solveTwoBoneIk(
  doc: SkelDoc,
  locals: BonePoseLocal[],
  upperIdx: number,
  lowerIdx: number,
  endIdx: number,
  targetWorldX: number,
  targetWorldY: number,
  weight: number,
  bendDir: 1 | -1,
): void {
  if (weight <= 0.001) return;
  const wBefore = evaluateWorldTransforms(doc, locals);
  const wUpper = wBefore[upperIdx];
  const wLower = wBefore[lowerIdx];
  const wEnd = wBefore[endIdx];
  if (!wUpper || !wLower || !wEnd) return;

  const ax = wUpper.worldX;
  const ay = wUpper.worldY;
  const bx = wLower.worldX;
  const by = wLower.worldY;
  const cx = wEnd.worldX;
  const cy = wEnd.worldY;

  const l1 = Math.hypot(bx - ax, by - ay);
  const l2 = Math.hypot(cx - bx, cy - by);
  if (l1 < 1e-3 || l2 < 1e-3) return;

  // Blend target with current end effector position by weight.
  const tx = cx + (targetWorldX - cx) * Math.max(0, Math.min(1, weight));
  const ty = cy + (targetWorldY - cy) * Math.max(0, Math.min(1, weight));

  const dx = tx - ax;
  const dy = ty - ay;
  const minDist = Math.abs(l1 - l2) + 0.5;
  const maxDist = Math.max(minDist + 0.5, l1 + l2 - 0.5);
  const rawDist = Math.hypot(dx, dy);
  const dist = Math.max(minDist, Math.min(maxDist, rawDist));

  const baseAngle = Math.atan2(dy, dx);
  const cosAlpha = Math.max(-1, Math.min(1, (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist)));
  const alpha = Math.acos(cosAlpha);

  // Desired world angle of segment A -> B and B -> C.
  const desiredAB = baseAngle + bendDir * alpha;
  const newBx = ax + Math.cos(desiredAB) * l1;
  const newBy = ay + Math.sin(desiredAB) * l1;
  const desiredBC = Math.atan2(ty - newBy, tx - newBx);

  // Offset between bone X-axis and actual child direction in current pose.
  const currUpperBoneAngle = Math.atan2(wUpper.c, wUpper.a);
  const currAB = Math.atan2(by - ay, bx - ax);
  const upperAxisOffset = currUpperBoneAngle - currAB;

  const currLowerBoneAngle = Math.atan2(wLower.c, wLower.a);
  const currBC = Math.atan2(cy - by, cx - bx);
  const lowerAxisOffset = currLowerBoneAngle - currBC;

  const targetUpperWorldDeg = (desiredAB + upperAxisOffset) * RAD_TO_DEG;
  locals[upperIdx].rotate = worldAngleToLocalRotateDelta(doc, upperIdx, targetUpperWorldDeg, wBefore);

  // Re-evaluate upper world before solving lower bone's local rotate.
  const wAfter = wBefore.slice();
  wAfter[upperIdx] = evaluateBoneWorldSingle(doc, upperIdx, locals[upperIdx], wAfter);
  const targetLowerWorldDeg = (desiredBC + lowerAxisOffset) * RAD_TO_DEG;
  locals[lowerIdx].rotate = worldAngleToLocalRotateDelta(doc, lowerIdx, targetLowerWorldDeg, wAfter);
}

/** Infers natural bend direction (+1 or -1) from setup pose joint triangle. */
export function inferBendDir(
  doc: SkelDoc,
  upperIdx: number,
  lowerIdx: number,
  endIdx: number,
  setupWorld: Array<{ worldX: number; worldY: number }>,
): 1 | -1 {
  const a = setupWorld[upperIdx];
  const b = setupWorld[lowerIdx];
  const c = setupWorld[endIdx];
  if (!a || !b || !c) return 1;
  const cross = (c.worldX - a.worldX) * (b.worldY - a.worldY) - (c.worldY - a.worldY) * (b.worldX - a.worldX);
  return cross >= 0 ? 1 : -1;
}
