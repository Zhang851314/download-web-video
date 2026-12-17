# GitHub 发布操作清单（先读再传）

> 本文件是一般性流程和合规提示，不构成法律意见。免责声明不能保证免除侵权或违约追责；最稳妥的是先取得原作者许可并履行第三方许可证。

## 一、上传前必须先处理的两件事

### 1. 联系原作者确认许可

原仓库 `https://github.com/nrz123/media-downloader` 目前从 GitHub API 看不到明确许可证字段（`license: null`）。仓库公开可读不等于允许复制、修改、再分发。建议先在原仓库开一个礼貌的 Issue 或通过其 GitHub 主页联系方式询问，例如：

> 您好，我基于您的 media-downloader 0.0.1 做了本地学习用的增强版本（保留您的署名和新旧版本说明），希望将修改后的源码以非商业/开源方式发布到我的 GitHub。请问您是否允许我发布衍生代码及修改版？如允许，请告知需要采用的许可证和署名方式；如不允许公开分发，我会只在本地使用。谢谢！

保留对方回复链接或截图到私有证据，不要在未获许可时自行标注“作者已授权”。把原作者要求的许可证文件/署名放入仓库。若对方允许，可在仓库根添加相应 `LICENSE` 文件；若不回复，建议先保持私有，不要公开上传衍生源码或包含原作者运行时/素材的二进制。

### 2. 不要把个人数据和本地程序一起上传

`.gitignore` 已忽略：
`app/`（含 Electron 运行时和本地拷贝的 ffmpeg 等大二进制）、`data/`（历史、日志、legal-acceptance.json、Chromium 缓存、Cookie 数据库、automation-paths.json）、`downloads/`、`automation-output/`、`test/evidence/`（含你真实历史的截图和标题）、测试沙盒、内部版 `README.md`、会暴露本机路径的诊断脚本和压缩包。
提交前再次核对：

```powershell
git status --short
git ls-files | Select-String -Pattern 'data/|downloads/|evidence/|automation-output/|\.exe$|\.mp4$|\.png$'
```

不应出现用户 Cookie、账号、下载链接历史、真实任务标题或个人桌面截图。公开仓库使用 `README.public.md` 的脱敏内容（发布时复制为仓库的 `README.md`），不要直接把含个人历史截图和本机路径的本地 `README.md` 上传。本项目已额外生成 `D:\download-web-videos\github-ready\`：里面是只含源码/公开文档/合成测试夹具的脱敏目录，根目录的 `README.md` 已是公开版，可直接用于上传。原始工作目录的 `.gitignore` 忽略 `/README.md`；`github-ready` 内的 `.gitignore` 不忽略它。

### 关于第三方软件授权（重要）

如果本机安装的 Photoshop、剪映、CapCut、美图等是盗版、破解版或来源不明版本：

- 不要随仓库上传、打包或用 Releases 分发这些软件的安装包、程序文件、破解补丁、激活工具、登录 Cookie 或会员素材。
- 本项目代码只是尝试调用用户自己电脑上已安装软件的公开接口/界面，不包含也不授予任何商业软件许可证，也不应被宣传为“可在无授权软件上运行”。
- 不要将含本机安装路径、软件关于页面、激活状态的截图或日志放进公开仓库/Release 说明。公开测试与宣传应使用合法授权版本；否则可能给项目带来额外法律风险。
- `data/automation-paths.json` 只存在本地、被 `.gitignore` 忽略，用于指定非默认安装路径；不要把本机配置提交。

## 二、推荐：源码仓库 + Releases 发二进制

GitHub 对 Git 仓库中的单个常规文件超过 **100 MB** 会拒绝；本应用 `media-downloader.exe` 约 177 MB、`ffmpeg.exe` 约 114 MB，不适合直接 git add。推荐：

- GitHub 仓库只放：`src/`、`tools/pack_asar.py`、文档、免责声明文本、公开 README、许可证/第三方声明（以及经过许可的测试/构建脚本）。
- 构建出的便携包压缩为 zip，作为 GitHub Releases 附件上传（单个 release asset 可远大于 100 MB，具体以 GitHub 当前限制为准）。
- 发布二进制前按 `THIRD_PARTY_NOTICES.md` 替换/合规处理本地复用的 FFmpeg/FFprobe，并附 GPL 许可证与源码获取方式。Electron/Chromium 许可文件也要带上。
- 若不希望上传任何二进制，源码仓库说明“仅源码，不含第三方程序文件，构建需自备相应组件”。

## 三、具体命令示例

以下命令会创建 Git 仓库并提交——请在你确认许可和完成清理后自己执行；在未明确要求前本项目未替你执行 commit/push。当前机器没有安装 `git` 或 `gh`，可选方案见文末“没有 Git 怎么上传”。

```powershell
cd D:\download-web-videos
git --version
git config user.name "你的 GitHub 显示名"
git config user.email "你的 GitHub 邮箱"

# 已准备好的脱敏目录就是 D:\download-web-videos\github-ready
cd D:\download-web-videos\github-ready

git init
git branch -M main
git add .
git status --short
git commit -m "feat: release download-web-videos 0.5.1 source"
```

在 GitHub 网页新建空仓库（不要勾 Add README/.gitignore/License），然后：

```powershell
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

如果有 GitHub CLI：

```powershell
gh auth login
gh repo create <仓库名> --public --source . --remote origin --push
```

## 四、Releases 发布步骤

1. 在 GitHub 仓库页面右侧 Releases → Draft a new release。
2. Tag：`v0.5.1`；标题：`download-web-videos 0.5.1`。
3. 上传便携包 zip 或仅放说明（取决于你是否选择发布二进制）。
4. 说明中写明：
   - 基于 nrz123/media-downloader 0.0.1 增强，非官方，无隶属；
   - 仅限合法授权内容，不绕过 VIP/DRM/付费导出；
   - 第三方组件及许可证链接；
   - SHA-256 校验值；
   - 首次启动会显示免责声明并要求确认。
5. 不要上传 `data/`、`downloads/`、个人截图或本地路径列表。

## 五、免责声明的真实作用

- 首次启动弹出版本化《使用须知与免责声明》，用户必须勾选并点击“同意并继续”；不同意应退出。该记录保存在 `data/legal-acceptance.json`。这能证明你尽到了提示义务、明确了使用边界。
- 但它**不能**让侵权、违约、故意或重大过失当然免责；若条款被认定不公平/格式条款无效，可能无法执行。不要写“本人不承担任何责任”之类绝对化表述。当前文本采用“适用法律允许的最大范围内”的限制，并明确不排除依法不能排除的责任。
- 如果计划商业化、公开分发二进制或大规模推广，请让当地知识产权/互联网律师审查许可证与免责声明。

## 六、发布前自检

- [ ] 已取得原作者许可并归档证据，或未公开衍生代码
- [ ] 已选并添加自有代码的 LICENSE；保留原作者/第三方许可
- [ ] 使用了脱敏 README（`README.public.md`），无个人历史截图/标题/路径
- [ ] `git ls-files` 中没有 data/downloads/evidence/automation-output/大二进制/Cookie
- [ ] FFmpeg/FFprobe 来源与 GPL 合规处理好
- [ ] Release 说明包含非官方声明、免责声明边界、校验值
- [ ] 未声称“已获 Adobe/字节/美图授权”

## 七、没有 Git 怎么上传（当前机器适用）

当前机器 `git` 和 `gh` 都未安装，有两种简单方式：

### 方式 A：GitHub 网页上传（最省事，适合源码）

1. 浏览器登录 https://github.com ，右上角 `+` → New repository。
2. Repository name 例如 `download-web-videos`；选择 Public（先确保已取得原作者许可）；**不要勾 Add a README file / .gitignore / license**（因为目录里已有）；点 Create repository。
3. 新仓库页面点击 **uploading an existing file**。
4. 打开本地 `D:\download-web-videos\github-ready`，全选里面的内容（不要选外层文件夹本身；`.gitignore` 是隐藏文件，可在资源管理器“查看→隐藏的项目”打开）拖到 GitHub 上传区域。
5. 等全部文件上传完，Commit changes 填写 `Initial release v0.5.1 source`，点 Commit changes。
6. 如需发二进制：不要拖约 175MB 的 ZIP 到 Git 仓库提交。进入仓库 Releases → Draft a new release → tag `v0.5.1` → 上传桌面上的 `download-web-videos-0.5.1-win64.zip` 到附件区域 → Publish release。
7. 上传后打开仓库主页检查 README 正常显示、仓库里没有 `app/`、`data/`、`downloads/`、`test/evidence/`。

### 方式 B：安装 GitHub Desktop 或 Git for Windows

- GitHub Desktop：https://desktop.github.com/ （安装包会附带 Git）。安装后登录 GitHub，File → Add Local Repository 选择 `D:\download-web-videos\github-ready`，若提示不是 Git 仓库则选择 create a repository；填写提交说明，点 Commit to main，再点 Publish repository（取消勾选 Keep this code private 即公开）。
- 或从 https://git-scm.com/download/win 安装 Git for Windows，之后在 PowerShell 执行上一节 `git init` 等命令；首次 push 可能弹出浏览器登录或要求 GitHub Personal Access Token。

无论哪种方式，都先完成原作者许可确认。不要把本机 `data/`、`downloads/`、`automation-output/`、`test/evidence/`、含本机路径的内部 README 或软件二进制加入仓库。
