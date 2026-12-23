// Unified semantic MotionSpec intermediate representation shared by all 4 modes.
import type { CoreBoneRole, ChainKind } from '../rig/types.ts';

export type EasingName =
  | 'linear'
  | 'easeIn'
  | 'easeOut'
  | 'easeInOut'
  | 'sharpIn'
  | 'sharpOut'
  | 'anticipate'
  | 'overshoot'
  | 'stepped';

export type BezierTuple = [number, number, number, number];

export type BoneEdit = {
  role: CoreBoneRole;
  /** Delta rotation relative to setup pose (deg) in full/retarget mode, or additive delta in variant mode. */
  rotDeg: number;
  /** Optional local translate delta relative to setup pose (px), typically used for pelvis (and rarely shoulders/weapon). */
  tx?: number;
  ty?: number;
  /** Optional scale multiplier relative to setup pose. */
  sx?: number;
  sy?: number;
};

export type IkGoal = {
  effector: 'l_foot' | 'r_foot' | 'l_hand' | 'r_hand';
  /** Normalized offset relative to pelvisHeight (x right, y up) or groundY for feet. */
  targetX: number;
  targetY: number;
  weight: number; // 0..1
  bendDir?: 1 | -1;
  /** When true on foot effectors, pins ankle to groundY (prevents penetration & foot slide). */
  pinToGround?: boolean;
};

export type Keypose = {
  time: number; // Seconds in [0, duration]
  label?: string; // e.g. anticipation, strike, hitstop, follow_through, recover
  easingOut: EasingName;
  bezier?: BezierTuple | null;
  bones: BoneEdit[];
  ikGoals?: IkGoal[];
};

export type MotionBeat = {
  start: number;
  end: number;
  phase: 'idle' | 'anticipation' | 'burst' | 'impact' | 'hitstop' | 'follow_through' | 'recover';
  note: string;
};

export type TimeWarpPoint = {
  srcTime: number; // Original animation time
  dstTime: number; // New animation time
};

export type PhysicsOverride = {
  kind?: ChainKind;
  chainId?: string;
  stiffnessScale: number; // 0.3..2.5
  dampingScale: number;   // 0.3..2.5
  lagScale: number;       // 0..2.5
  breezeAmp: number;      // 0..15 deg subtle wind wave
  breezeFreq: number;     // 0.2..4 Hz
};

export type MotionSpec = {
  schemaVersion: 'motion-spec-1';
  name: string;
  sourceMode: 'variant' | 'retarget' | 'text' | 'video';
  baseAnimationName: string | null;
  duration: number;
  loop: boolean;
  lockRoot: boolean;
  /** When true and baseAnimationName exists, keyposes represent additive offsets over time-warped base animation. */
  additiveOverBase: boolean;
  /** Global amplitude multiplier when additiveOverBase or retargeted. */
  amplitudeScale: number;
  /** Optional piecewise time remap from original animation (used by Variant mode). */
  timeWarp: TimeWarpPoint[];
  /** Preserve original animation's deform timelines (time-warped) when variant mode is active. */
  preserveBaseDeform: boolean;
  /** Preserve original animation's drawOrder & slot attachment timelines. */
  preserveBaseSlotsAndDrawOrder: boolean;
  beats: MotionBeat[];
  keyposes: Keypose[];
  physics: PhysicsOverride[];
  notes: string[];
};

export type PoseDeltaPatch = {
  /** Target time window [startTime, endTime] in seconds; applies smooth bell weight peaking at center. */
  startTime: number;
  endTime: number;
  role: CoreBoneRole;
  addRotDeg: number;
  addTx?: number;
  addTy?: number;
};

export type MotionPatch = {
  summary: string;
  newDuration?: number;
  amplitudeScale?: number;
  timeWarp?: TimeWarpPoint[];
  poseDeltas?: PoseDeltaPatch[];
  replaceKeyposes?: Keypose[];
  physics?: PhysicsOverride[];
  notes?: string[];
};

export type ReviewIssue = {
  time: number;
  role: string;
  category: 'clipping' | 'foot_slide' | 'ground_penetration' | 'stiff' | 'balance' | 'weapon_dir' | 'pacing' | 'loop_seam' | 'reference_mismatch' | 'anchor';
  severity: 'error' | 'warn' | 'info';
  description: string;
  fixHint: string;
};

export type ReviewReport = {
  overallScore: number; // 0..100
  gameReady: boolean;
  summary: string;
  issues: ReviewIssue[];
  patch: MotionPatch | null;
};

export const EASING_BEZIERS: Record<Exclude<EasingName, 'linear' | 'stepped'>, BezierTuple> = {
  easeIn: [0.42, 0, 1, 1],
  easeOut: [0, 0, 0.58, 1],
  easeInOut: [0.42, 0, 0.58, 1],
  sharpIn: [0.7, 0, 0.95, 0.25],
  sharpOut: [0.08, 0.85, 0.22, 1],
  anticipate: [0.36, -0.35, 0.65, 1],
  overshoot: [0.22, 1, 0.36, 1.25],
};
