# download-web-videos

一个本地运行的 Windows 媒体下载与创作软件自动化辅助工具（Electron）。**作者：天佑。** 非任何商业软件官方产品。

> **download-web-videos 由天佑基于 GitHub 作者 nrz123 的 media-downloader 开源软件（0.0.1）改良重写**，保留原作者署名。上游仓库未检索到明确许可证；在公开再分发前请先取得原作者许可。详见 [NOTICE.md](NOTICE.md) 与 [docs/GITHUB_PUBLISH.md](docs/GITHUB_PUBLISH.md)。

## 功能

### 媒体下载器

- 0.5.1 应用新图标：用户提供的环形播放/进度标志，已做成圆角 PNG 与 16–256px 多尺寸 ICO，写入界面标志、窗口标题栏/任务栏、可执行文件资源和桌面快捷方式。
- yt-dlp 网络下载 + MSE 网页捕获双引擎；yt-dlp 不支持或需要 fresh cookies 时自动回退网页捕获。
- 最佳/4K/1080p/720p/480p/360p/仅音频 MP3 画质选择；可选播放列表、中英字幕、读取浏览器 Cookie。
- 粘贴整段平台分享文案时自动提取链接；抖音 modal 链接规范化。
- MSE 捕获自动合并音视频（ffprobe + ffmpeg），输出 MP4/WebM/MKV。
- 串行任务队列、进度/速度/ETA、取消/重试/删除/清除已结束、历史记录、目录选择。
- 修复中文/emoji 文件名编码；旧历史乱码路径自动回查修复。
- MSE 捕获播放结束后 10 秒无新分片自动收尾合并；播放中可点「完成并合并」；若继续有后续片段会自动取消收尾、不误截断。
- 捕获时默认开启「暂停时自动静音续播」：暂停视频后自动静音继续播放以保持播放器缓冲；可在主界面取消勾选。该功能是继续播放/取流，不是绕过 DRM 或提高源站分片速度。
- 智能下载先尝试 yt-dlp 直取，只有失败且属于不支持/需要登录的站点才自动回退；回退任务带「已先尝试 yt-dlp 直取」标记。
- 捕获窗口拦截 `bytedance://`、`douyin://` 等自定义协议，避免 Windows 弹出“获取打开此链接的应用”。
- 主界面顶部「使用手册」内置使用说明书、注意事项、文件位置、自动化边界与常见问题 FAQ。

### 创作软件自动化工作台（阶段 1 + 阶段 2 基础）

- **阶段 1 官方接口**：Adobe Photoshop（COM/ExtendScript 或 `Photoshop.exe -r` 文件桥）、Premiere Pro ExtendScript 工程素材清单脚本、Lightroom SDK 原件导出 `.lrplugin` 生成。
- **阶段 2 桌面连接器基础**：剪映专业版、CapCut 国际版、美图秀秀安装检测、启动与窗口聚焦；完整界面自动化动作需实机录制/验证。
- 只做合法授权范围内的素材读取、整理、辅助导出；**不绕过 VIP/SVIP/订阅导出、不去水印、不破解 DRM/授权**。
- 本项目不捆绑、不分发任何第三方剪辑/P图软件本体或破解/激活工具；用户需自行确保本机软件具有合法授权。公开测试请使用合法授权版本。
- 本机检测结果与能力状态在自动化工作台实时显示；未安装的软件不会假装可用。

### 首次启动免责声明

首次打开主窗口显示《使用须知与免责声明》，必须滚动阅读、勾选同意后才能继续；拒绝则退出。同意记录带版本和哈希保存在本地 `data/legal-acceptance.json`；声明更新后重新确认。

免责声明不能保证免除法律责任，不构成法律意见。公开发布前请阅读 [NOTICE.md](NOTICE.md)、[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)、[docs/GITHUB_PUBLISH.md](docs/GITHUB_PUBLISH.md)。

## 运行环境

- Windows 10/11 x64。
- Electron 28.2.6 运行时外壳（发行包需自备，不包含在 Git 源码中）。
- 可选媒体组件：yt-dlp、FFmpeg、FFprobe（发行包请从官方来源获取并遵守许可证）。
- 源码应用本体无 npm 依赖；界面为纯 HTML/CSS/JS。

## 源码结构

```text
src/
  main.js                 主进程：下载任务、MSE 捕获、法律确认、IPC
  automation.js           六款创作软件连接器
  legal-text.js           首次启动免责声明文本
  preload.js              MSE 捕获窗口隔离预加载
  ui-preload.js           主界面 contextBridge
  automation-preload.js   自动化工作台 contextBridge
  capture-inject.js       Media Source Extensions Hook
  url-utils.js            分享文案提链 / URL 规范化
  renderer/               主界面与自动化工作台 HTML/CSS/JS
tools/pack_asar.py        带 SHA-256 integrity 的 ASAR 打包器
docs/GITHUB_PUBLISH.md    GitHub 发布与许可检查清单
test/capture_fixture/     本地 MSE 测试页面与小型合成媒体
```

## 打包

构建目录布局约定为 `app\`（Electron 运行时副本）加 `app\resources\app.asar`：

```powershell
python tools\pack_asar.py src app\resources\app.asar
```

第三方二进制放在 `app\resources\bin\{yt-dlp,ffmpeg,ffprobe}.exe`（不纳入 Git）。或设置 `MDC_BIN_DIR`、`MDC_*_PATH` 进行本地调试。

## 自动化工作台的能力边界

- Photoshop：`检测 ExtendScript 接口`（当 COM 可用时直接 COM；否则 `Photoshop.exe -r` 文件桥）；`导出当前文档可见顶层图层为 PNG` 需要已打开且你有权处理的文档（裁剪/隐藏/群组特殊模式请先在副本验证）。
- Premiere Pro：仅生成官方 ExtendScript 工程素材清单脚本，需用户在 Premiere 中运行；未实现直接控制时间线/绕过导出限制。
- Lightroom：生成官方 SDK 插件导出所选照片原件副本，需用户在 Lightroom 中加载插件；无 Lightroom 环境下未实机验证。
- 剪映专业版：已安装时可以启动/聚焦；完整自动剪辑动作尚未实机录制。
- CapCut 国际版、美图秀秀：本机未安装，保留连接器与安装检测。
- 自动化操作会读写本地工程/素材，请先备份；勿无人值守处理唯一副本。

## 许可与署名

- 原始项目：nrz123/media-downloader (https://github.com/nrz123/media-downloader)
- download-web-videos 修改/重写代码的作者为天佑，其许可由作者在确认上游授权后决定。
- 第三方 Electron/Chromium、yt-dlp、FFmpeg 等见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
