# SPINE Architecture Overview

本文档描述 `d:\SPINE-portable-20260917` 中两个独立应用的分层边界、解耦后的模块划分、安全/构建约束与统一验证命令。

---

## 1. 工作区边界（Workspace Boundaries）

| 工作区 | 路径 | 端口 | 职责 | 隔离关系 |
| --- | --- | --- | --- | --- |
| **SPINE 换皮工作台（主应用）** | `SPINE-portable-20260917/CODE` | `5178` | Spine 角色部件拆分、自动重绘/换皮工作流、API 中转站/模型管理、本地产线 Host | 独立前端与 Node Host；构建清单受 `校验/校验包完整性.mjs` 校验 |
| **AI Spine 动作工坊（伴生应用）** | `motion-studio` | `5180` | Spine 动作变体、跨模板迁移、文生/视频转动作、物理编译与 SA 游戏化体检 | 仅只读挂载 `SPINE-portable-20260917/assets/backup` 模板；独立状态与 `dist/` |

---

## 2. 主应用分层架构（`SPINE-portable-20260917/CODE`）

```mermaid
flowchart LR
  UI["Workbench UI (src/workbench/*)"] --> Domain["Domain & Core (src/domain/*, src/modules/*)"]
  UI --> Host["Local Workspace Host (scripts/component-workspace-host.mjs)"]
  Host --> HostModules["Host Feature Modules (scripts/host-modules/*, scripts/host/*)"]
  HostModules --> Domain
```

### 2.1 Reskin 核心引擎（12 模块严格无环 DAG）

入口外观：[runner.ts](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/modules/reskin/runner.ts)

`src/modules/reskin/runner/` 拆分为 12 个无环子模块（由 `verify-all.mjs` 自动检测 0 cycle）：

- `types.ts` — 流程状态与生成任务核心类型定义
- `state.ts` — 工作流状态读写、步骤转移与快照规范化
- `capture.ts` — 视图抓取与参考图生成输入准备
- `rigPrep.ts` — 模板骨架/部件前置准备与槽位对齐
- `widen.ts` — 部件边界扩边与裁剪补偿逻辑
- `partAssembly.ts` — 多部件合成与层级装配
- `outputBuilder.ts` — 生成产物组装与结果归一化
- `transport.ts` — 与本地 Host 生成服务之间的 HTTP 传输与轮询
- `generation.ts` — Design / Pose / Sheet / Weapon 各阶段调度与并行执行
- `editing.ts` — 重绘、爆炸图贴回与局部修补操作
- `viewModel.ts` — 向 UI 暴露的只读视图投影与状态摘要
- `exporter.ts` — Spine bundle 与工程产物导出

### 2.2 Reskin 工作台 UI

- 提示词预览子域：
  - [promptPreviewHelpers.ts](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/promptPreviewHelpers.ts) — 作用域匹配、审查图片映射与 VLM 输入辅助函数
  - [PromptItemDetail.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/PromptItemDetail.tsx) — 单条提示词明细、角色图与 VLM 审查交互展示
  - [PromptPreviewBox.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/PromptPreviewBox.tsx) — 容器协调与 VLM 焦点/中文输入法防抖护栏
- 换皮主页面子视图（从 [ReskinPage.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/ReskinPage.tsx) 拆分）：
  - [reskinPrefs.ts](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/reskinPrefs.ts) — 本地偏好持久化与辅助常量
  - [ImageLightbox.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/ImageLightbox.tsx) — 大图预览弹层
  - [SheetTrioComparison.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/SheetTrioComparison.tsx) — 图集三联对照视图
  - [PoseEnhanceCard.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/PoseEnhanceCard.tsx) — Pose 增强与清晰度调整卡片
  - [PreviewCompareStage.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/PreviewCompareStage.tsx) — 前后对比舞台与缩放交互
  - [SingleComposerPanel.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/SingleComposerPanel.tsx) — 单步/自动串联编排面板
  - [DesignStepView.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/DesignStepView.tsx) — Design 阶段视图
  - [PoseStepView.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/PoseStepView.tsx) — Pose 阶段与双图对比视图
  - [SheetsStepView.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/SheetsStepView.tsx) — Sheet 贴图阶段视图
  - [GeneratedStepView.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/reskin/GeneratedStepView.tsx) — 完成产物预览与导出视图

### 2.3 API 设置领域层与工作台

- 领域层：
  - [storeNormalization.ts](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/domain/api-settings/storeNormalization.ts) — 状态/Provider/Model 纯规范化、终结点拼装与检索文本投影
  - [apiSettingsStore.ts](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/domain/api-settings/apiSettingsStore.ts) — 加密 Vault 集成、状态持久化与并发变更控制
- 工作台 UI：
  - [workbenchHelpers.ts](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/api-settings/workbenchHelpers.ts) — 表单草稿、状态文案、索引筛选与会话凭据 API 封装
  - [ProviderCard.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/api-settings/ProviderCard.tsx) — 中转站状态卡片
  - [ProviderDialogs.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/api-settings/ProviderDialogs.tsx) — Toast 区域、导入预览、新增/编辑中转站与清除密钥确认弹框
  - [ProviderModelDialogs.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/api-settings/ProviderModelDialogs.tsx) — 可用模型白名单管理与远端模型索引弹框
  - [ModelManagerDialogs.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/api-settings/ModelManagerDialogs.tsx) — 能力分类模型管理与单模型协议详情弹框
  - [ApiSettingsWorkbench.tsx](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/src/workbench/api-settings/ApiSettingsWorkbench.tsx) — 主配置工作台编排

### 2.4 Workspace Host 拆分子域

[component-workspace-host.mjs](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/scripts/component-workspace-host.mjs) 负责 HTTP 服务、安全头、会话引导、限流及主路由分发，具体业务主机逻辑挂载于 `scripts/host-modules/`：

- [providerConfigProjectionHost.mjs](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/scripts/host-modules/providerConfigProjectionHost.mjs) — Sanitized Provider 配置校验、模型候选项投影、运行时 Adapter 构造与 `/api/provider/model-list` 宿主拉取
- [roleProductionAssetsHost.mjs](file:///d:/SPINE-portable-20260917/SPINE-portable-20260917/CODE/scripts/host-modules/roleProductionAssetsHost.mjs) — 静态安全路径校验、预览截图索引与模板运行时资产解析
- 以及既有的 `localWorkflowGenerationHost.mjs`、`templateLibraryHost.mjs`、`spineProjectHost.mjs`、`vlmAnalysisHost.mjs`

---

## 3. 动作工坊分层架构（`motion-studio`）

- Host 服务端（`motion-studio/host/`）：
  - [templates-store.mjs](file:///d:/SPINE-portable-20260917/motion-studio/host/templates-store.mjs) — Atlas 页解析、只读备份与自定义上传模板发现/文件读取
  - [ai-proxy.mjs](file:///d:/SPINE-portable-20260917/motion-studio/host/ai-proxy.mjs) — OpenAI Responses 代理、`json_schema -> json_object` 回退、多图探活与审计日志
  - [server.mjs](file:///d:/SPINE-portable-20260917/motion-studio/host/server.mjs) — 本地 HTTP 启动、Host/Origin 校验与薄路由转发
- Web 工作流与界面（`motion-studio/web/`）：
  - [templateTransfer.ts](file:///d:/SPINE-portable-20260917/motion-studio/web/workflow/templateTransfer.ts) — 模板/Rig 加载、自定义模板上传与 ZIP 导出
  - [motionWorkflow.ts](file:///d:/SPINE-portable-20260917/motion-studio/web/workflow/motionWorkflow.ts) — 4 种生成模式与多轮视觉自审闭环编排
  - [usePlaybackClock.ts](file:///d:/SPINE-portable-20260917/motion-studio/web/hooks/usePlaybackClock.ts) — 双视口同步播放时钟 Hook
  - [MotionSidebar.tsx](file:///d:/SPINE-portable-20260917/motion-studio/web/components/MotionSidebar.tsx) — 模式选择、模板管理与已保存动作列表
  - [MotionStage.tsx](file:///d:/SPINE-portable-20260917/motion-studio/web/components/MotionStage.tsx) — 双对比视口、时间轴控制与零 API 成本实时物理滑块
  - [MotionInspector.tsx](file:///d:/SPINE-portable-20260917/motion-studio/web/components/MotionInspector.tsx) — 参数配置、SA 体检报告、导出与自审卡片
  - [App.tsx](file:///d:/SPINE-portable-20260917/motion-studio/web/App.tsx) — 顶栏、状态协调与弹框装配

---

## 4. 安全与构建红线（Invariants）

1. **严格 CSP（`style-src 'self'`）**：`CODE/src/workbench/reskin/` 下除历史遗留的 `TemplateEditor.tsx` 外，新增与拆分后的 `.tsx` 组件严禁使用内联 `style={{}}`，必须通过 CSS 类控制样式（由 `reskin-prompt-preview-smoke.mjs` AST/文本扫描强制保障）。
2. **凭据与端点绑定不变量**：API 密钥只保存在浏览器加密 Vault 及宿主内存会话中，永不落盘为 `api-settings.json`；宿主转发模型列表时必须显式校验 `modelListTargetAllowed(sessions.readCredentialEndpointOrigin(...))` 与读写分层限流规则（由 `security-boundary-smoke.mjs` 和 `reskin-parallel-smoke.mjs` 守护）。
3. **只重建前端产物**：便携包内的 `CODE/dist/template-assets` 与 `CODE/dist/workflow-background-assets` 为预构建资产，禁止执行 `toolchain-command.mjs build`，前端重编仅使用 `build-frontend`。

---

## 5. 标准开发与验收命令

在 `SPINE-portable-20260917/CODE` 下可执行：

- 类型检查：`npm run typecheck`
- 核心快速回归（11 项冒烟 + DAG 检测）：`npm run verify:fast`
- 全量常规回归（35 项只读冒烟 + DAG 检测）：`npm run verify:all`
- 含慢速启动/构建保护测试的全量验证：`.toolchain\node\node.exe scripts/verify-all.mjs --include-slow`
- 构建前端并刷新构建回执：`npm run build:frontend`
- 包完整性只读校验：`npm run verify:integrity`

在 `motion-studio` 下可执行：

- 类型检查：`npm run typecheck`
- 核心单测：`npm run test:core`
- 前端构建：`npm run build`
