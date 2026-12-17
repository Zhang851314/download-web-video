# Third-Party Notices / 第三方组件与许可证提示

本文件随源码分发，不改变任何第三方许可证。对外发布二进制产物时，请同时附带各组件原始许可证全文、版权声明和源码获取方式。

| 组件 | 当前版本 / 来源 | 许可证/合规提示 |
|---|---|---|
| Electron / Chromium | 原安装的 Electron 28.2.6（Chromium 120.0.6099.291、Node.js 18.18.2 运行时），来自用户已安装的 media-downloader 外壳 | Electron 为 MIT；Chromium 包含多种开源许可证，见发行包内 `LICENSE.electron.txt`、`LICENSES.chromium.html`。对外发布二进制须保留这些文件。 |
| yt-dlp.exe | 2026.12.12 官方 GitHub Release，SHA-256 `4ECF269CF8D492DF9A1E5C8B52658A2B531BB18CB7739045229707FA3D8C76B6`，与官方 `SHA2-256SUMS` 一致 | 上游为 Unlicense（详见 https://github.com/yt-dlp/yt-dlp ）。自行下载最新版并保留官方 LICENSE。 |
| FFmpeg `ffmpeg.exe` | 本机已有构建：`4.4.1-full_build-www.gyan.dev`，SHA-256 `78C5B75623A0AC03C0FB9B047474685127F453BC6CEF00B9AF7D80E9EAF50C96`；来源为另一本地应用内的 gyan.dev full build | FFmpeg 为 LGPL/GPL 项目；该 full build 为 GPL 构建。**当前二进制是本地复用，不是从官方发布页重新下载验证的发行件。公开上传二进制前建议换用 gyan.dev/BtbN 官方新版，并履行 GPL 源码提供、许可证文本等义务。** 项目：https://ffmpeg.org/ |
| FFprobe `ffprobe.exe` | 6.1.1 裁剪构建，SHA-256 `40C85EADFB67257F19521041E07C34ED0B7B3D212C64760316290D262D2526B1`；来自本机已有 Trae CN 资源目录 | FFmpeg 项目工具，GPL 构建。因来源为第三方应用内置二进制，公开分发时建议替换为官方完整构建并附许可证、源码获取方式。 |
| Node.js（开发/测试） | DeepSeek Harness 运行时 Node，仅开发测试；可选 | Node.js 为 MIT；不随应用发行。 |
| Electron 应用依赖 | download-web-videos 0.5.0 无 npm 第三方库；界面为纯 HTML/CSS/JS | 本项目自有代码 |

## 自动化连接器

- Premiere Pro ExtendScript、Lightroom SDK Lua 插件、Photoshop ExtendScript 仅使用公开脚本接口/应用自带功能，不包含 Adobe 的源代码、插件二进制、密钥或破解逻辑，也不授予任何 Adobe 订阅或 VIP 权限。
- 本项目不分发 Adobe/剪映/CapCut/美图等商业软件本体。若用户本机安装的是盗版或破解版本，不要将其程序、补丁、激活信息或含本机路径的截图/日志上传到公开仓库或发行包；公开测试和宣传应使用合法授权软件。
- 剪映、CapCut、美图秀秀连接器仅做安装检测、启动/聚焦等基础桌面操作，不含其客户端代码、会员绕过或素材解密。
- 导出/使用素材时须确保你拥有相应图片、视频、音乐、字体的使用权；Adobe Stock/剪映会员素材/模板的授权限制仍由对应平台许可决定。

## 对外发布二进制前的检查

1. 用你自行从官方下载并验证哈希的 yt-dlp、FFmpeg、FFprobe 替换当前本地复用版本。
2. 随发行包附带 `NOTICE.md`、`THIRD_PARTY_NOTICES.md`、`src/legal-text.js` 对应声明、Electron/Chromium 许可证文件、FFmpeg 许可证与源码获取链接。
3. 不要把用户 Cookie、历史记录、自动化输出或截图证据打进发行包。
