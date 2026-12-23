// Semantic skeleton profile types cached per template.

export type CoreBoneRole =
  | 'root'
  | 'pelvis'
  | 'torso'
  | 'chest'
  | 'neck'
  | 'head'
  | 'l_upper_arm'
  | 'l_forearm'
  | 'l_hand'
  | 'r_upper_arm'
  | 'r_forearm'
  | 'r_hand'
  | 'l_thigh'
  | 'l_shin'
  | 'l_foot'
  | 'l_toe'
  | 'r_thigh'
  | 'r_shin'
  | 'r_foot'
  | 'r_toe'
  | 'weapon_root'
  | 'weapon_tip';

export type ChainKind = 'weapon_tail' | 'hair' | 'robe' | 'sleeve' | 'ribbon';

export type SecondaryChain = {
  id: string;
  label: string;
  kind: ChainKind;
  bones: number[]; // Ordered parent -> child
  stiffness: number; // 0.05..0.95
  damping: number; // 0.05..0.95
  gravity: number; // -2..2
  lagGain: number; // 0..2
  maxAngleDeg: number; // Clamp relative swing per bone
};

export type AnchorBinding = {
  boneIndex: number;
  name: string;
  driverBoneIndex: number;
  offsetX: number;
  offsetY: number;
  kind: 'head' | 'center' | 'role';
};

export type BoneEnvelope = {
  boneIndex: number;
  rotMin: number;
  rotMax: number;
  rotP05: number;
  rotP95: number;
  txMin: number;
  txMax: number;
  tyMin: number;
  tyMax: number;
};

export type RigProfile = {
  schemaVersion: 'rig-profile-1';
  templateId: string;
  skeletonHash: string | null;
  skeletonVersion: string | null;
  fps: number;
  facing: 'right' | 'left';
  groundY: number;
  characterHeight: number;
  pelvisHeight: number;
  roles: Partial<Record<CoreBoneRole, number>>;
  anchors: AnchorBinding[];
  secondaryChains: SecondaryChain[];
  hiddenSlotNames: string[];
  hiddenBoneIndices: number[];
  envelopes: Record<number, BoneEnvelope>;
  notes: string[];
  confirmedByUser: boolean;
};

export const CORE_BONE_ROLES: CoreBoneRole[] = [
  'root', 'pelvis', 'torso', 'chest', 'neck', 'head',
  'l_upper_arm', 'l_forearm', 'l_hand',
  'r_upper_arm', 'r_forearm', 'r_hand',
  'l_thigh', 'l_shin', 'l_foot', 'l_toe',
  'r_thigh', 'r_shin', 'r_foot', 'r_toe',
  'weapon_root', 'weapon_tip',
];
