// JSON Schema definitions for OpenAI Responses text.format + strict runtime validators.
import { CORE_BONE_ROLES, type CoreBoneRole, type ChainKind } from '../rig/types.ts';
import type { EasingName, Keypose, MotionPatch, MotionSpec, PhysicsOverride, ReviewReport } from './types.ts';

const EASING_NAMES: EasingName[] = [
  'linear', 'easeIn', 'easeOut', 'easeInOut', 'sharpIn', 'sharpOut', 'anticipate', 'overshoot', 'stepped',
];
const CHAIN_KINDS: ChainKind[] = ['weapon_tail', 'hair', 'robe', 'sleeve', 'ribbon'];
const IK_EFFECTORS = ['l_foot', 'r_foot', 'l_hand', 'r_hand'] as const;

const BONE_EDIT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['role', 'rotDeg'],
  properties: {
    role: { type: 'string', enum: CORE_BONE_ROLES },
    rotDeg: { type: 'number', minimum: -360, maximum: 360 },
    tx: { type: 'number', minimum: -400, maximum: 400 },
    ty: { type: 'number', minimum: -400, maximum: 400 },
    sx: { type: 'number', minimum: 0.4, maximum: 2.0 },
    sy: { type: 'number', minimum: 0.4, maximum: 2.0 },
  },
};

const KEYPOSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['time', 'easingOut', 'bones'],
  properties: {
    time: { type: 'number', minimum: 0, maximum: 12 },
    label: { type: 'string' },
    easingOut: { type: 'string', enum: EASING_NAMES },
    bones: { type: 'array', items: BONE_EDIT_SCHEMA },
    ikGoals: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['effector', 'targetX', 'targetY', 'weight'],
        properties: {
          effector: { type: 'string', enum: [...IK_EFFECTORS] },
          targetX: { type: 'number', minimum: -6, maximum: 6 },
          targetY: { type: 'number', minimum: -3, maximum: 6 },
          weight: { type: 'number', minimum: 0, maximum: 1 },
          pinToGround: { type: 'boolean' },
          bendDir: { type: 'integer', enum: [-1, 1] },
        },
      },
    },
  },
};

const TIME_WARP_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['srcTime', 'dstTime'],
    properties: {
      srcTime: { type: 'number', minimum: 0, maximum: 15 },
      dstTime: { type: 'number', minimum: 0, maximum: 15 },
    },
  },
};

const PHYSICS_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['stiffnessScale', 'dampingScale', 'lagScale', 'breezeAmp', 'breezeFreq'],
    properties: {
      kind: { type: 'string', enum: CHAIN_KINDS },
      chainId: { type: 'string' },
      stiffnessScale: { type: 'number', minimum: 0.3, maximum: 2.5 },
      dampingScale: { type: 'number', minimum: 0.3, maximum: 2.5 },
      lagScale: { type: 'number', minimum: 0, maximum: 2.5 },
      breezeAmp: { type: 'number', minimum: 0, maximum: 15 },
      breezeFreq: { type: 'number', minimum: 0.2, maximum: 4 },
    },
  },
};

export const MOTION_PATCH_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'notes'],
  properties: {
    summary: { type: 'string' },
    newDuration: { type: 'number', minimum: 0.25, maximum: 10 },
    amplitudeScale: { type: 'number', minimum: 0.3, maximum: 2.2 },
    timeWarp: TIME_WARP_SCHEMA,
    poseDeltas: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['startTime', 'endTime', 'role', 'addRotDeg'],
        properties: {
          startTime: { type: 'number', minimum: 0, maximum: 12 },
          endTime: { type: 'number', minimum: 0, maximum: 12 },
          role: { type: 'string', enum: CORE_BONE_ROLES },
          addRotDeg: { type: 'number', minimum: -180, maximum: 180 },
          addTx: { type: 'number', minimum: -200, maximum: 200 },
          addTy: { type: 'number', minimum: -200, maximum: 200 },
        },
      },
    },
    replaceKeyposes: { type: 'array', items: KEYPOSE_SCHEMA },
    physics: PHYSICS_SCHEMA,
    notes: { type: 'array', items: { type: 'string' } },
  },
};

export const MOTION_SPEC_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'duration', 'loop', 'beats', 'keyposes', 'physics', 'notes'],
  properties: {
    name: { type: 'string' },
    duration: { type: 'number', minimum: 0.25, maximum: 10 },
    loop: { type: 'boolean' },
    amplitudeScale: { type: 'number', minimum: 0.3, maximum: 2.0 },
    beats: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['start', 'end', 'phase', 'note'],
        properties: {
          start: { type: 'number', minimum: 0, maximum: 10 },
          end: { type: 'number', minimum: 0, maximum: 10 },
          phase: { type: 'string', enum: ['idle', 'anticipation', 'burst', 'impact', 'hitstop', 'follow_through', 'recover'] },
          note: { type: 'string' },
        },
      },
    },
    keyposes: { type: 'array', items: KEYPOSE_SCHEMA },
    physics: PHYSICS_SCHEMA,
    notes: { type: 'array', items: { type: 'string' } },
  },
};

export const REVIEW_REPORT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['overallScore', 'gameReady', 'summary', 'issues', 'patch'],
  properties: {
    overallScore: { type: 'number', minimum: 0, maximum: 100 },
    gameReady: { type: 'boolean' },
    summary: { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['time', 'role', 'category', 'severity', 'description', 'fixHint'],
        properties: {
          time: { type: 'number', minimum: 0, maximum: 12 },
          role: { type: 'string' },
          category: {
            type: 'string',
            enum: ['clipping', 'foot_slide', 'ground_penetration', 'stiff', 'balance', 'weapon_dir', 'pacing', 'loop_seam', 'reference_mismatch', 'anchor'],
          },
          severity: { type: 'string', enum: ['error', 'warn', 'info'] },
          description: { type: 'string' },
          fixHint: { type: 'string' },
        },
      },
    },
    patch: { anyOf: [MOTION_PATCH_JSON_SCHEMA, { type: 'null' }] },
  },
};

const ROLE_SET = new Set<string>(CORE_BONE_ROLES);
const EASING_SET = new Set<string>(EASING_NAMES);
const clamp = (v: number, lo: number, hi: number, fallback = 0) =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;

function sanitizeKeypose(raw: unknown, maxDur: number): Keypose | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const time = clamp(Number(r.time), 0, maxDur, -1);
  if (time < 0) return null;
  const easingOut = EASING_SET.has(String(r.easingOut)) ? String(r.easingOut) as EasingName : 'easeInOut';
  const bonesRaw = Array.isArray(r.bones) ? r.bones : [];
  const bones = bonesRaw
    .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object' && ROLE_SET.has(String((b as Record<string, unknown>).role))))
    .map((b) => ({
      role: String(b.role) as CoreBoneRole,
      rotDeg: clamp(Number(b.rotDeg), -360, 360, 0),
      ...(b.tx !== undefined ? { tx: clamp(Number(b.tx), -400, 400, 0) } : {}),
      ...(b.ty !== undefined ? { ty: clamp(Number(b.ty), -400, 400, 0) } : {}),
      ...(b.sx !== undefined ? { sx: clamp(Number(b.sx), 0.4, 2.0, 1) } : {}),
      ...(b.sy !== undefined ? { sy: clamp(Number(b.sy), 0.4, 2.0, 1) } : {}),
    }));
  const ikGoals = Array.isArray(r.ikGoals)
    ? r.ikGoals
      .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === 'object' && IK_EFFECTORS.includes(String((g as Record<string, unknown>).effector) as typeof IK_EFFECTORS[number])))
      .map((g) => ({
        effector: String(g.effector) as typeof IK_EFFECTORS[number],
        targetX: clamp(Number(g.targetX), -6, 6, 0),
        targetY: clamp(Number(g.targetY), -3, 6, 0),
        weight: clamp(Number(g.weight), 0, 1, 1),
        ...(typeof g.pinToGround === 'boolean' ? { pinToGround: g.pinToGround } : {}),
        ...(g.bendDir === -1 || g.bendDir === 1 ? { bendDir: g.bendDir as 1 | -1 } : {}),
      }))
    : undefined;
  return {
    time,
    ...(typeof r.label === 'string' && r.label.trim() ? { label: r.label.trim().slice(0, 40) } : {}),
    easingOut,
    bones,
    ...(ikGoals?.length ? { ikGoals } : {}),
  };
}

function sanitizePhysics(raw: unknown): PhysicsOverride[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
    .map((p) => ({
      ...(typeof p.kind === 'string' && CHAIN_KINDS.includes(p.kind as ChainKind) ? { kind: p.kind as ChainKind } : {}),
      ...(typeof p.chainId === 'string' && p.chainId.trim() ? { chainId: p.chainId.trim() } : {}),
      stiffnessScale: clamp(Number(p.stiffnessScale), 0.3, 2.5, 1),
      dampingScale: clamp(Number(p.dampingScale), 0.3, 2.5, 1),
      lagScale: clamp(Number(p.lagScale), 0, 2.5, 1),
      breezeAmp: clamp(Number(p.breezeAmp), 0, 15, 0),
      breezeFreq: clamp(Number(p.breezeFreq), 0.2, 4, 1),
    }));
}

export function sanitizeMotionName(raw: string, fallback = 'ai_motion'): string {
  const clean = raw.trim().replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]/gu, '_').replace(/_+/gu, '_').slice(0, 48);
  return clean || fallback;
}

export function validateMotionSpecPayload(raw: unknown, mode: MotionSpec['sourceMode'], fallbackName: string): MotionSpec {
  if (!raw || typeof raw !== 'object') throw new Error('AI 返回的 MotionSpec 不是有效对象');
  const r = raw as Record<string, unknown>;
  const duration = clamp(Number(r.duration), 0.25, 10, 1.0);
  const keyposes = (Array.isArray(r.keyposes) ? r.keyposes : [])
    .map((k) => sanitizeKeypose(k, duration))
    .filter((k): k is Keypose => k !== null)
    .sort((a, b) => a.time - b.time);
  if (keyposes.length < 2) throw new Error('AI 返回的关键姿势少于 2 个，无法编译动作');
  const beats = (Array.isArray(r.beats) ? r.beats : [])
    .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'))
    .map((b) => ({
      start: clamp(Number(b.start), 0, duration, 0),
      end: clamp(Number(b.end), 0, duration, duration),
      phase: (['idle', 'anticipation', 'burst', 'impact', 'hitstop', 'follow_through', 'recover'].includes(String(b.phase))
        ? String(b.phase) : 'burst') as MotionSpec['beats'][number]['phase'],
      note: String(b.note ?? '').slice(0, 120),
    }));
  return {
    schemaVersion: 'motion-spec-1',
    name: sanitizeMotionName(String(r.name ?? fallbackName), fallbackName),
    sourceMode: mode,
    baseAnimationName: null,
    duration,
    loop: Boolean(r.loop),
    lockRoot: true,
    additiveOverBase: false,
    amplitudeScale: clamp(Number(r.amplitudeScale ?? 1), 0.3, 2.0, 1),
    timeWarp: [],
    preserveBaseDeform: false,
    preserveBaseSlotsAndDrawOrder: false,
    beats,
    keyposes,
    physics: sanitizePhysics(r.physics),
    notes: Array.isArray(r.notes) ? r.notes.map((n) => String(n).slice(0, 200)).slice(0, 12) : [],
  };
}

export function validateMotionPatchPayload(raw: unknown, maxDuration = 10): MotionPatch {
  if (!raw || typeof raw !== 'object') throw new Error('AI 返回的 MotionPatch 不是有效对象');
  const r = raw as Record<string, unknown>;
  const newDuration = r.newDuration !== undefined ? clamp(Number(r.newDuration), 0.25, 10, maxDuration) : undefined;
  const effectiveMax = newDuration ?? maxDuration;
  const timeWarp = Array.isArray(r.timeWarp)
    ? r.timeWarp
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
      .map((p) => ({
        srcTime: clamp(Number(p.srcTime), 0, 15, 0),
        dstTime: clamp(Number(p.dstTime), 0, 15, 0),
      }))
      .sort((a, b) => a.srcTime - b.srcTime)
    : undefined;
  const poseDeltas = Array.isArray(r.poseDeltas)
    ? r.poseDeltas
      .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object' && ROLE_SET.has(String((d as Record<string, unknown>).role))))
      .map((d) => ({
        startTime: clamp(Number(d.startTime), 0, effectiveMax, 0),
        endTime: clamp(Number(d.endTime), 0, effectiveMax, effectiveMax),
        role: String(d.role) as CoreBoneRole,
        addRotDeg: clamp(Number(d.addRotDeg), -180, 180, 0),
        ...(d.addTx !== undefined ? { addTx: clamp(Number(d.addTx), -200, 200, 0) } : {}),
        ...(d.addTy !== undefined ? { addTy: clamp(Number(d.addTy), -200, 200, 0) } : {}),
      }))
    : undefined;
  const replaceKeyposes = Array.isArray(r.replaceKeyposes)
    ? r.replaceKeyposes.map((k) => sanitizeKeypose(k, effectiveMax)).filter((k): k is Keypose => k !== null).sort((a, b) => a.time - b.time)
    : undefined;
  return {
    summary: String(r.summary ?? '').slice(0, 300),
    ...(newDuration !== undefined ? { newDuration } : {}),
    ...(r.amplitudeScale !== undefined ? { amplitudeScale: clamp(Number(r.amplitudeScale), 0.3, 2.2, 1) } : {}),
    ...(timeWarp && timeWarp.length >= 2 ? { timeWarp } : {}),
    ...(poseDeltas?.length ? { poseDeltas } : {}),
    ...(replaceKeyposes && replaceKeyposes.length >= 2 ? { replaceKeyposes } : {}),
    ...(r.physics !== undefined ? { physics: sanitizePhysics(r.physics) } : {}),
    ...(Array.isArray(r.notes) ? { notes: r.notes.map((n) => String(n).slice(0, 200)).slice(0, 12) } : {}),
  };
}

export function validateReviewReportPayload(raw: unknown, maxDuration = 10): ReviewReport {
  if (!raw || typeof raw !== 'object') throw new Error('AI 返回的审片报告格式错误');
  const r = raw as Record<string, unknown>;
  const issues = (Array.isArray(r.issues) ? r.issues : [])
    .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === 'object'))
    .map((i) => ({
      time: clamp(Number(i.time), 0, maxDuration, 0),
      role: String(i.role ?? 'general').slice(0, 40),
      category: (['clipping', 'foot_slide', 'ground_penetration', 'stiff', 'balance', 'weapon_dir', 'pacing', 'loop_seam', 'reference_mismatch', 'anchor'].includes(String(i.category))
        ? String(i.category) : 'pacing') as ReviewReport['issues'][number]['category'],
      severity: (['error', 'warn', 'info'].includes(String(i.severity)) ? String(i.severity) : 'warn') as ReviewReport['issues'][number]['severity'],
      description: String(i.description ?? '').slice(0, 240),
      fixHint: String(i.fixHint ?? '').slice(0, 240),
    }));
  const patch = r.patch && typeof r.patch === 'object' ? validateMotionPatchPayload(r.patch, maxDuration) : null;
  return {
    overallScore: clamp(Number(r.overallScore), 0, 100, 0),
    gameReady: Boolean(r.gameReady),
    summary: String(r.summary ?? '').slice(0, 400),
    issues,
    patch,
  };
}
