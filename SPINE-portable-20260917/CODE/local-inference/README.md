# SPINE 本地抠图推理运行时

该目录只服务于现有 SPINE Host。浏览器不直接启动 Python，也不能传入文件路径、命令或模型 URL。

模型与依赖不会在打开页面、选择图片或恢复工作稿时下载。显式安装入口为：

```powershell
.toolchain\node\node.exe scripts\local-inference-install.mjs --runtime --confirmed
.toolchain\node\node.exe scripts\local-inference-install.mjs --model frameronin-u2net --confirmed
```

`model-manifest.json` 固定来源、文件大小与 SHA-256。资源只有在依赖锁、文件哈希和固定探针推理都通过后才会显示“可用”。模型推理输出是原尺寸 straight-alpha RGBA PNG；网络 mask 仅是内部中间结果。

已注册的资源包括 ISNet General、ISNet Anime、U²-Net、U²-Netp、BiRefNet HR-matting、EZ-CorridorKey 和 Real-ESRGAN。ISNet Anime 与 U²-Netp 按 rembg 对应 `DisSession` / `U2netpSession` 实现预处理及蒙版回采，源码参考库只在开发时读取，运行不依赖参考库，也不安装或动态导入 rembg。官方 rembg v0.0.0 权重先按上游源码 MD5 核对，再固定本地 SHA-256；具体来源与契约见 `outputs/analysis/2026-09-14-cutout-v2/models/new-model-resources.json`（相对项目根目录）。

Windows 私有运行时固定 PyTorch 2.8.0+cu126 / torchvision 0.23.0+cu126，官方 wheel URL 和 SHA-256 由 manifest 的 `runtimeWheels` 绑定；不会自动替换模型或借用其他项目运行时。ONNX 模型沿用当前 ONNX Runtime CPU 后端，显式请求不可用 CUDA 时返回错误。

CorridorKey 当前只开放已验证的 CUDA 路线。原生 2048×2048 网络和 512×512 低显存细化保留；GTX 1660 6GB 已跑通真实推理。旧 CPU 配方保留但立即明确报错，需用户显式选择自动检测或 CUDA 后继续，其余模型 CPU 路线不受此限制。这里的本机技术验证不表示所有图像的去背美术质量均合格。

从 `CODE/` 运行下面入口，对每条路线重新执行 Host helper 的固定探针和 1254×1254 原图推理，检查 PNG、尺寸与 SHA-256，结果逐模型保存到 `outputs/analysis/2026-09-14-cutout-v2/models/`：

```powershell
.toolchain\node\node.exe scripts\local-inference-v2-evidence.mjs
```

可用 `--models=isnet-anime,u2netp` 选择路线。CorridorKey 每个探针/完整推理有 5 分钟取消上限，其他路线为 10 分钟；运行记录中的失败不会转换成可用状态。

Host 接入 `scripts/local-inference-host.mjs` 导出的 `createLocalInferenceHost`。正式 Host 已经完成来源、会话和 JSON 边界检查后，将 `/api/local-inference/*` 请求交给其 `dispatch`。该 helper 自己继续执行模型白名单、PNG 字节/像素上限、参数、单任务、临时路径和取消检查。
