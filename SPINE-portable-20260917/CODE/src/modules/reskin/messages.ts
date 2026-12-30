// Shared user-facing status labels, error messages, and filename helpers for reskin UI and task manager.
import type { ReskinCheckpoint, ReskinRunRecord } from './core/contracts.ts';
import { latestCompletedSheetGroup, latestSheetGroup } from './core/revisions.ts';
import type { UploadNote } from './core/uploadPart.ts';

export type ReskinAt = ReskinCheckpoint | 'done';
export type ReskinProblem = { text: string; action?: 'retry' | 'settings' };

export const RESUME_NOTICE = '有换皮任务还没收完结果，正在后台继续接收，不会重复发送。';

export const isPendingStatus = (status: string) => ['preparing', 'generating', 'processing'].includes(status);

export const atOf = (record: ReskinRunRecord): ReskinAt | null => (
  record.status === 'done' ? 'done' : record.status === 'waiting' ? record.checkpoint : null
);

export const STATUS_TEXT: Record<string, string> = {
  done: '已完成',
  failed: '没有完成',
  unknown: '等待服务确认结果',
  cancelled: '已取消',
  waiting: '等你确认',
  preparing: '准备中',
  queued: '排队中',
  generating: '生成中',
  processing: '贴回部件中',
};

export const ERROR_TEXT: Record<string, string> = {
  RESKIN_REFERENCE_TOO_LARGE: '这张图超过 20 MB，换一张小一点的图。',
  RESKIN_REFERENCE_UNREADABLE: '这张图读不出来，换一张 PNG 或 JPG。',
  RESKIN_MODEL_UNSUPPORTED: '这个模型不能用来换皮，到接口设置里选一个标着「可换皮」的。',
  RESKIN_INTERRUPTED_BEFORE_SEND: '上次在发送前被中断了，请重新开始。',
  RESKIN_TEMPLATE_CHANGED: '模板已经更新，请重新开始。',
  RESKIN_RECEIVE_PAUSED: '暂时连不上服务。已发出的请求不会重复发送，下次打开时会接着接收结果。',
  RESKIN_RUN_NOT_READY: '这条换皮现在正在操作中或已被其他窗口占用，请稍候再试。',
  RESKIN_FAILED: '请求没有成功。',
  RESKIN_RESULT_UNREADABLE: '收到的图读不出来。',
  RESKIN_OUTCOME_UNKNOWN: '不知道刚才那次请求有没有成功，可能已经扣费。',
  RESKIN_GENERATION_CANCELLED: '已取消。',
  RESKIN_REPAINT_INTERRUPTED: '上次的重画没有全部完成，没画成的部件保持原来的版本，可以再选它们重画。',
  RESKIN_WEAPON_EMPTY: '参考图里没认出武器，武器保持原来的版本。',
  RESKIN_WEAPON_REFERENCE_TOO_LARGE: '武器图超过 20 MB，换一张小一点的图。',
  RESKIN_WEAPON_REFERENCE_UNREADABLE: '武器图读不出来，换一张 PNG 或 JPG。',
  RESKIN_COMPANION_REFERENCE_TOO_LARGE: '坐骑/魂体参考图超过 20 MB，换一张小一点的图。',
  RESKIN_COMPANION_REFERENCE_UNREADABLE: '坐骑/魂体参考图读不出来，换一张 PNG 或 JPG。',
  RESKIN_PART_REFERENCE_TOO_LARGE: '参考图超过 20 MB，换一张小一点的图。',
  RESKIN_PART_REFERENCE_UNREADABLE: '参考图读不出来，换一张 PNG 或 JPG。',
  RESKIN_DESIGN_REFERENCE_TOO_LARGE: '三视图超过 20 MB，换一张小一点的图。',
  RESKIN_DESIGN_REFERENCE_UNREADABLE: '三视图读不出来，换一张 PNG 或 JPG。',
  RESKIN_POSE_REFERENCE_TOO_LARGE: '同姿势图超过 20 MB，换一张小一点的图。',
  RESKIN_POSE_REFERENCE_UNREADABLE: '同姿势图读不出来，换一张 PNG 或 JPG。',
  RESKIN_UPLOAD_TOO_LARGE: '这张图超过 20 MB，换一张小一点的图。',
  RESKIN_UPLOAD_UNREADABLE: '这张图读不出来，换一张 PNG、JPG 或 WebP。',
  RESKIN_UPLOAD_EMPTY: '这张图是全透明的，里面没有东西。',
  RESKIN_UPLOAD_OUTSIDE: '这张图全画在这个部件的轮廓外面，裁完什么都不剩。',
  RESKIN_UPLOAD_NOT_USED: '这张图没能换上，部件保持原来的版本。',
  RESKIN_SHARP_FAILED: '这台电脑没能生成 2 倍清晰的成品，先保持模板原尺寸。',
  ATLAS_REGION_TOO_LARGE: '扩展后这个部件超过了贴图上限（2048 像素），把比例调小一点。',
  RESKIN_WIDEN_UNSUPPORTED: '这个部件暂时不能扩展网格。',
  RESKIN_VLM_NOT_CONFIGURED: '尚未在「接口设置」中启用视觉分析模型（VLM），可先在下方手动点选部件留空或添加合并扩展。',
  WORKFLOW_DETAIL_UNSUPPORTED: '这个模型没有选的这档画质，没有发送。换一档再试。',
  'provider-request-detail-unsupported': '这个模型没有选的这档画质，没有发送。换一档再试。',
  'provider-request-prompt-too-long': '提示词超过这个模型的长度上限，没有发送。把修改要求写短一点，或者换一个模型。',
  'provider-result-empty': '这个模型没有返回图片，可以再试一次，或者换一个模型。',
  'provider-http-400-api-key-invalid': '接口返回 API Key 无效，到「接口设置」里检查填写的 Key。（400）',
  'provider-http-400-failed-precondition': '接口拒绝了这次请求：可能是当前代理地区不受支持，或账号未开通付费计费（例如 Nano Banana 3 仅支持付费账户）。（400）',
  'provider-http-400-invalid-argument': '接口判定请求参数不被该模型接受，请检查模型或画质设置，或者换一个模型试试。（400）',
  'provider-http-403-permission-denied': 'API Key 权限不足或未开通该模型的使用权限，请在接口设置或服务商后台检查。（403）',
  PROVIDER_IDRAW_NOT_LOGGED_IN: '小绘还没登录，请先在左下角或「接口设置」里登录你的小绘账号。',
  PROVIDER_IDRAW_EXPIRED: '小绘登录已过期，请重新登录小绘账号。',
  PROVIDER_IDRAW_LOGIN_REJECTED: '小绘账号或密码不对，请重新登录。',
  PROVIDER_IDRAW_UNREACHABLE: '连不上小绘服务（idrawweb.dobest.com），请检查公司内网连接后再试。',
  PROVIDER_IDRAW_UPLOAD_FAILED: '参考图上传到小绘失败，请稍后重试。',
  PROVIDER_IDRAW_ADD_REJECTED: '小绘拒绝了这个生成任务，可能是额度不足或提示词/参数受限。',
  PROVIDER_IDRAW_TASK_FAILED: '小绘生成任务失败，可以重试一次或换一个模型。',
  PROVIDER_IDRAW_TIMEOUT: '小绘生成超时，可到小绘网页查看任务是否已完成。',
  PROVIDER_IDRAW_DOWNLOAD_FAILED: '从小绘下载成图失败，请稍后重试。',
  PROVIDER_IDRAW_MODEL_UNSUPPORTED: '小绘暂不支持这个型号，请在模型列表里换一个。',
};

export const UPLOAD_NOTE_TEXT: Record<UploadNote, string> = {
  aspect: '这张图的长宽比例和这个部件不一样，已经按原比例缩进框里、居中放好。最好在「下载这个部件」的图上改。',
  cut: '超出这个部件轮廓的部分已经裁掉：这个部件的形状和模板一样，只能改轮廓里面的颜色、花纹和细节。',
  opaque: '这张图没有透明背景，已经按这个部件的轮廓裁好。',
  small: '这张图比部件小，放大后会有点糊。',
};

const PROVIDER_STATUS_TEXT: Record<string, string> = {
  400: '这个模型不接受这次请求，把画质调低一档，或者换一个模型试试。',
  401: '中转站说 Key 无效，到接口设置里检查这个中转站的 Key。',
  403: '中转站拒绝了这个 Key，多半是令牌额度用完了，或者没有这个模型的权限。',
  404: '中转站上没有这个接口，到接口设置里检查地址。',
  413: '图片太大，这个模型收不下，换一个模型试试。',
  429: '这个模型现在太忙，系统已自动短暂停顿排队，稍后再试或调低并发数。',
  500: '中转站出错了，过一会儿再试，或者换一个模型。',
  503: '中转站现在没有这个模型的可用线路，换一个模型试试。',
  504: '这个模型响应太慢，中转站等不到结果。把画质调低一档再试，或者换一个模型。',
  524: '这个模型响应太慢，中转站等不到结果。把画质调低一档再试，或者换一个模型。',
};

export const errorTextOf = (code: string): string | undefined => {
  const status = /^provider-http-(?:status-)?(\d{3})(?:-|$)/u.exec(code)?.[1];
  return ERROR_TEXT[code] ?? (status && PROVIDER_STATUS_TEXT[status] ? `${PROVIDER_STATUS_TEXT[status]}（${status}）` : undefined);
};

export const problemFor = (value: unknown): ReskinProblem => {
  const code = value instanceof Error ? value.message : String(value ?? '');
  if (code === 'RESKIN_MODEL_UNSUPPORTED' || code === 'RESKIN_VLM_NOT_CONFIGURED') return { text: ERROR_TEXT[code], action: 'settings' };
  if (code.startsWith('RESKIN_VLM_FAILED:')) {
    return { text: `视觉模型暂时没能返回判定结果（${code.slice('RESKIN_VLM_FAILED:'.length)}），已保留当前对齐设置，你仍可直接手动勾选留空或合并扩展。` };
  }
  if ([
    'RESKIN_REFERENCE_TOO_LARGE', 'RESKIN_REFERENCE_UNREADABLE', 'RESKIN_WEAPON_REFERENCE_TOO_LARGE', 'RESKIN_WEAPON_REFERENCE_UNREADABLE',
    'RESKIN_COMPANION_REFERENCE_TOO_LARGE', 'RESKIN_COMPANION_REFERENCE_UNREADABLE',
    'RESKIN_PART_REFERENCE_TOO_LARGE', 'RESKIN_PART_REFERENCE_UNREADABLE', 'RESKIN_DESIGN_REFERENCE_TOO_LARGE', 'RESKIN_DESIGN_REFERENCE_UNREADABLE',
    'RESKIN_POSE_REFERENCE_TOO_LARGE', 'RESKIN_POSE_REFERENCE_UNREADABLE', 'RESKIN_RUN_NOT_READY', 'RESKIN_UPLOAD_TOO_LARGE',
    'RESKIN_UPLOAD_UNREADABLE', 'RESKIN_UPLOAD_EMPTY', 'RESKIN_UPLOAD_OUTSIDE', 'RESKIN_UPLOAD_NOT_USED',
    'ATLAS_REGION_TOO_LARGE', 'RESKIN_WIDEN_UNSUPPORTED',
  ].includes(code)) return { text: ERROR_TEXT[code] };
  return { text: errorTextOf(code) ?? (code ? `这次换皮没有完成（${code}）。` : '这次换皮没有完成。'), action: 'retry' };
};

export function earlyFailure(record: ReskinRunRecord, step: 'design' | 'pose'): string {
  const last = record.requests
    .filter((request) => request.kind === step && (step === 'design' || (request.design ?? null) === (record.design ?? null)))
    .at(-1);
  if (!last || last.status === 'received' || last.status === 'cancelled' || last.status === 'pending' || last.status === 'sent') return '';
  const code = last.errorCode ?? record.errorCode ?? '';
  return errorTextOf(code) ?? (code ? `请求没有成功（${code}）。` : '请求没有成功。');
}

export function weaponNoticeOf(record: ReskinRunRecord): string {
  const requests = record.requests ?? [];
  const waveGroup = latestCompletedSheetGroup(requests) ?? latestSheetGroup(requests);
  if (requests.some((request) => request.kind === 'weapon' && request.group >= waveGroup && request.status === 'received' && request.weapon)) return '';
  const first = requests.find((request) => request.kind === 'weapon' && request.group === waveGroup);
  if (first?.status === 'received') return '参考图里没认出武器，沿用了模板的武器。';
  if (first?.status === 'cancelled') return '武器那一次已取消，沿用了模板的武器。';
  if (first?.status === 'failed' || first?.status === 'unknown') return '武器没换成，沿用了模板的武器。';
  return '';
}

/** Strips file extension from a dropped/selected image File to suggest a clean default skin name. */
export function skinNameFromFile(file: Blob | null | undefined): string {
  if (!file || !('name' in file) || typeof file.name !== 'string') return '';
  const base = file.name.replace(/\.[^.]+$/u, '').trim();
  // Ignore generic clipboard names like "image" or "blob".
  if (!base || /^(?:image|blob|pasted[_ -]?image)$/iu.test(base)) return '';
  return base.slice(0, 60);
}

/** Human-readable display label for a run, combining template name and optional skin name. */
export function runDisplayLabel(templateName: string, skinName?: string | null): string {
  const cleanSkin = (skinName ?? '').trim();
  return cleanSkin ? `${templateName} · ${cleanSkin}` : templateName;
}

export function formatDurationCompact(ms: number): string {
  const secs = Math.max(0, Math.round(ms / 1000));
  if (secs < 1) return '不到 1 秒';
  if (secs < 60) return `${secs} 秒`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return rem ? `${mins} 分 ${rem} 秒` : `${mins} 分钟`;
}

export type GenerationModelInput = {
  modelName?: string | null;
  remoteModelId?: string | null;
  providerName?: string | null;
  detail?: { resolution?: string | null; quality?: string | null } | null;
};

export type GenerationModelInfo = {
  modelName?: string;
  modelDetail?: string;
  modelTitle?: string;
};

const MODEL_QUALITY_LABEL: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
};

/** Formats the active model's name, quality/resolution suffix, and full hover title for live generating UI. */
export function describeGenerationModel(
  choice: GenerationModelInput | null | undefined,
  fake: boolean,
): GenerationModelInfo {
  if (fake || !choice) return {};
  const display = (choice.modelName ?? '').trim();
  const remote = (choice.remoteModelId ?? '').trim();
  const modelName = display && remote && display !== remote ? `${display} (${remote})` : (remote || display);
  if (!modelName) return {};

  const resolution = (choice.detail?.resolution ?? '').trim();
  const quality = (choice.detail?.quality ?? '').trim();
  const qualityText = quality && quality !== 'auto' ? (MODEL_QUALITY_LABEL[quality] ?? quality) : '';

  const detailParts: string[] = [];
  if (resolution) detailParts.push(resolution);
  if (qualityText) detailParts.push(`精细度${qualityText}`);
  const modelDetail = detailParts.length ? detailParts.join(' · ') : undefined;

  const titleParts = [`当前调用模型：${modelName}`];
  const provider = (choice.providerName ?? '').trim();
  if (provider) titleParts.push(`接口：${provider}`);
  if (resolution) titleParts.push(`画质：${resolution}`);
  if (qualityText) titleParts.push(`精细度：${qualityText}`);

  return { modelName, modelDetail, modelTitle: titleParts.join(' · ') };
}

export type InferredPendingTaskSummary = {
  kind: 'prepare' | 'design' | 'pose' | 'generate' | 'repaint' | 'exploded';
  runningAt: ReskinAt;
  subject: string;
  redraw: boolean;
  expectedRequests: number;
  stage: 'preparing' | 'generating' | 'processing' | 'repainting';
  modelName?: string;
  modelDetail?: string;
  modelTitle?: string;
};

/** Infers live task metadata from a persisted in-flight record so reload/cross-tab recovery restores full UI state. */
export function inferPendingRunTaskSummary(record: ReskinRunRecord): InferredPendingTaskSummary {
  const requests = record.requests ?? [];
  const activeReqs = requests.filter((r) => r.status === 'sent' || r.status === 'pending');
  const sentReqs = activeReqs.filter((r) => r.status === 'sent' || r.operationId !== null);
  const focusReqs = sentReqs.length > 0 ? sentReqs : activeReqs;
  const lastFocus = focusReqs.at(-1) ?? requests.at(-1);

  let kind: InferredPendingTaskSummary['kind'] = 'generate';
  let runningAt: ReskinAt = 'generated';
  let subject = '部件图';

  if (record.status === 'preparing') {
    kind = 'prepare';
    runningAt = record.checkpoint ?? 'sheets';
    subject = '部件版';
  } else if (record.checkpoint === 'design' || lastFocus?.kind === 'design') {
    kind = 'design';
    runningAt = 'design';
    subject = '三视图';
  } else if (record.checkpoint === 'pose' || lastFocus?.kind === 'pose') {
    kind = 'pose';
    runningAt = 'pose';
    subject = '同姿势图';
  } else if (lastFocus?.kind === 'repaint') {
    kind = 'repaint';
    runningAt = record.checkpoint === 'preview' ? 'preview' : 'generated';
    subject = '选中的部件';
  } else if (lastFocus?.kind === 'exploded') {
    kind = 'exploded';
    runningAt = record.checkpoint ?? 'preview';
    subject = '自由拆件图';
  }

  const sameKindCount = focusReqs.filter((r) => (
    kind === 'generate' ? (r.kind === 'sheet' || r.kind === 'weapon') : r.kind === kind
  )).length;
  const expectedRequests = Math.max(1, sameKindCount || focusReqs.length || 1);
  const redraw = kind === 'design'
    ? requests.some((r) => r.kind === 'design' && r.status === 'received')
    : kind === 'pose'
      ? requests.some((r) => r.kind === 'pose' && r.status === 'received' && (r.design ?? null) === (record.design ?? null))
      : kind === 'repaint';
  const modelReq = [...focusReqs].reverse().find((r) => r.modelName || r.remoteModelId);
  const modelInfo = describeGenerationModel(
    modelReq
      ? { modelName: modelReq.modelName, remoteModelId: modelReq.remoteModelId }
      : { remoteModelId: record.remoteModelId },
    record.fake,
  );
  const stage: InferredPendingTaskSummary['stage'] = record.status === 'preparing'
    ? 'preparing'
    : record.status === 'processing'
      ? 'processing'
      : kind === 'repaint'
        ? 'repainting'
        : 'generating';

  return {
    kind,
    runningAt,
    subject,
    redraw,
    expectedRequests,
    stage,
    ...modelInfo,
  };
}
