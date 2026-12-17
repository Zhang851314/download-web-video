'use strict';

/**
 * download-web-videos 0.5.1 (author: 天佑) automation connectors.
 * Only operates software/assets the user is entitled to use. No license, paywall,
 * DRM or watermark bypass is implemented.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function safeReadDirs(dir) {
    try { return fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
}

function findFirst(paths, isFile = true) {
    for (const p of paths) {
        if (!p) continue;
        try {
            if (isFile ? fs.statSync(p).isFile() : fs.statSync(p).isDirectory()) return p;
        } catch (_) { /* keep looking */ }
    }
    return null;
}

function expandVersioned(parent, names, sub = '') {
    const out = [];
    for (const entry of safeReadDirs(parent)) {
        if (!entry.isDirectory()) continue;
        if (names.some((n) => entry.name.toLowerCase().startsWith(n))) {
            out.push(path.join(parent, entry.name, ...(sub ? [sub] : [])));
        }
    }
    return out;
}

function buildExecutableCandidates(overrides = {}) {
    const home = process.env.USERPROFILE || '';
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

    const ps = [
        process.env.MDC_PS_PATH, overrides.photoshop,
        ...expandVersioned(path.join(pf, 'Adobe'), ['adobe photoshop']).map((d) => path.join(d, 'Photoshop.exe')),
    ];
    const premiere = [
        process.env.MDC_PREMIERE_PATH, overrides.premiere,
        ...expandVersioned(path.join(pf, 'Adobe'), ['adobe premiere']).map((d) => path.join(d, 'Adobe Premiere Pro.exe')),
    ];
    const lightroom = [
        process.env.MDC_LIGHTROOM_PATH, overrides.lightroom,
        path.join(pf, 'Adobe', 'Adobe Lightroom Classic', 'Lightroom.exe'),
        path.join(pf, 'Adobe', 'Adobe Lightroom', 'Lightroom.exe'),
        ...expandVersioned(path.join(pf, 'Adobe'), ['adobe lightroom']).map((d) => path.join(d, 'Lightroom.exe')),
    ];
    const jianying = [
        process.env.MDC_JIANYING_PATH, overrides.jianying,
        path.join(local, 'JianyingPro', 'Apps', 'JianyingPro.exe'),
        ...expandVersioned(path.join(local, 'JianyingPro', 'Apps'), ['10.', '9.', '11.', '12.']).map((d) => path.join(d, 'JianyingPro.exe')),
    ];
    const capcut = [
        process.env.MDC_CAPCUT_PATH, overrides.capcut,
        path.join(local, 'Programs', 'CapCut', 'CapCut.exe'),
        path.join(pf, 'CapCut', 'CapCut.exe'),
        ...expandVersioned(path.join(local, 'CapCut', 'Apps'), ['']).map((d) => path.join(d, 'CapCut.exe')),
        ...expandVersioned(path.join(local, 'Programs'), ['capcut']).map((d) => path.join(d, 'CapCut.exe')),
    ];
    const meitu = [
        process.env.MDC_MEITU_PATH, overrides.meitu,
        path.join(pf, 'Meitu', 'Meitu Xiuxiu', 'Meitu.exe'),
        path.join(pf86, 'Meitu', 'Meitu Xiuxiu', 'Meitu.exe'),
        path.join(local, 'Programs', 'Meitu', 'Meitu.exe'),
    ];
    return { photoshop: ps, premiere, lightroom, jianying, capcut, meitu };
}

const ACTIONS = {
    photoshop: [
        { id: 'ping', label: '检测 ExtendScript 接口', kind: 'official' },
        { id: 'export_layers', label: '导出当前文档可见图层为 PNG', kind: 'official', confirm: '将读取 Photoshop 当前打开的文档并导出可见顶层图层为 PNG；不会合入会员素材，也不会修改保存原文档。请确认文档已备份。' },
    ],
    premiere: [
        { id: 'generate_inventory_script', label: '生成工程素材清单脚本 (.jsx)', kind: 'official' },
        { id: 'launch', label: '启动 Premiere Pro', kind: 'launch' },
    ],
    lightroom: [
        { id: 'generate_plugin', label: '生成 Lightroom 导出原件插件 (.lrplugin)', kind: 'official' },
        { id: 'launch', label: '启动 Lightroom', kind: 'launch' },
    ],
    jianying: [
        { id: 'launch', label: '启动剪映专业版', kind: 'ui' },
        { id: 'focus', label: '聚焦剪映窗口', kind: 'ui' },
    ],
    capcut: [
        { id: 'launch', label: '启动 CapCut 国际版', kind: 'ui' },
        { id: 'focus', label: '聚焦 CapCut 窗口', kind: 'ui' },
    ],
    meitu: [
        { id: 'launch', label: '启动美图秀秀', kind: 'ui' },
        { id: 'focus', label: '聚焦美图秀秀窗口', kind: 'ui' },
    ],
};

const APP_META = [
    { id: 'photoshop', name: 'Adobe Photoshop', stage: 1, connector: '官方 COM / ExtendScript', note: '已实现脚本检测与当前文档可见图层 PNG 导出。' },
    { id: 'premiere', name: 'Adobe Premiere Pro', stage: 1, connector: '官方 ExtendScript', note: '生成官方工程素材清单脚本；需在 Premiere 的 文件→脚本 中运行。' },
    { id: 'lightroom', name: 'Adobe Lightroom / Classic', stage: 1, connector: '官方 SDK 插件 (Lua)', note: '生成导出所选照片原件的 .lrplugin；通过增效工具管理器加载。' },
    { id: 'jianying', name: '剪映专业版', stage: 2, connector: 'Windows 桌面 UI 基础连接器', note: '当前连接器提供启动/聚焦；完整的剪辑界面自动化需按实机版本录制动作并在授权账号下导出。' },
    { id: 'capcut', name: 'CapCut 国际版', stage: 2, connector: 'Windows 桌面 UI 基础连接器', note: '本机未检测到安装；安装后可使用启动/聚焦，复杂编辑动作待实机录制验证。' },
    { id: 'meitu', name: '美图秀秀', stage: 2, connector: 'Windows 桌面 UI 基础连接器', note: '本机未检测到安装；安装后可使用启动/聚焦，复杂修图动作待实机录制验证。' },
];

function timestamp() {
    const d = new Date();
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function runPowerShell(script, timeoutMs = 180000) {
    return new Promise((resolve) => {
        const encoded = Buffer.from(script, 'utf16le').toString('base64');
        let child;
        try {
            child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
                windowsHide: true,
                env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
            });
        } catch (err) {
            resolve({ code: -1, stdout: '', stderr: err.message, timedOut: false });
            return;
        }
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (_) { /* ignore */ }
        }, timeoutMs);
        child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
        child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
        child.once('error', (err) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: `${stderr}\n${err.message}`, timedOut }); });
        child.once('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
    });
}

function psQuote(value) {
    return "'" + String(value).replace(/'/g, "''") + "'";
}

function jsString(value) {
    return JSON.stringify(String(value).replace(/\\/g, '/'));
}

async function runPhotoshopCom(jsx, timeoutMs) {
    const b64 = Buffer.from(jsx, 'utf8').toString('base64');
    const script = [
        '$ErrorActionPreference = "Stop"',
        '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
        'try {',
        '  $ps = New-Object -ComObject Photoshop.Application',
        `  $jsx = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(${psQuote(b64)}))`,
        '  $result = $ps.DoJavaScript($jsx)',
        '  Write-Output ("MDC_PS_RESULT=" + [string]$result)',
        '} catch {',
        '  Write-Output ("MDC_PS_ERROR=" + $_.Exception.Message)',
        '  exit 1',
        '}',
    ].join('\n');
    return runPowerShell(script, timeoutMs);
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

/**
 * Fallback for Photoshop installs whose COM class is not registered:
 * use the documented command line switch `Photoshop.exe -r script.jsx` and
 * have the ExtendScript write its return value into a local result file.
 */
async function runPhotoshopFileBridge(exePath, jsx, outputRoot, timeoutMs) {
    if (!exePath) return { ok: false, error: '未检测到 Photoshop.exe，且 COM 接口不可用' };
    const bridgeDir = path.join(outputRoot, '.bridge');
    fs.mkdirSync(bridgeDir, { recursive: true });
    const token = `ps-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const scriptFile = path.join(bridgeDir, `${token}.jsx`);
    const resultFile = path.join(bridgeDir, `${token}.txt`);
    const expression = String(jsx).trim().replace(/;+\s*$/, '');
    const wrapped = `#target photoshop
var __mdcResult = '';
try {
    __mdcResult = 'OK|' + String((function () {
        return (${expression});
    })());
} catch (__mdcError) {
    __mdcResult = 'ERROR|' + String(__mdcError) + ' (line ' + String(__mdcError.line || '?') + ')';
}
try {
    var __mdcOut = new File(${jsString(resultFile)});
    __mdcOut.encoding = 'UTF-8';
    if (__mdcOut.open('w')) { __mdcOut.write(__mdcResult); __mdcOut.close(); }
} catch (__mdcWriteError) {}
`;
    fs.writeFileSync(scriptFile, '\uFEFF' + wrapped, 'utf8');
    try {
        const child = spawn(exePath, ['-r', scriptFile], {
            detached: true,
            stdio: 'ignore',
            cwd: path.dirname(exePath),
            windowsHide: false,
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
        });
        child.unref();
    } catch (err) {
        return { ok: false, error: `启动 Photoshop 脚本桥失败：${err.message}` };
    }
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        if (fs.existsSync(resultFile)) {
            await sleep(120);
            const text = fs.readFileSync(resultFile, 'utf8').trim();
            if (text.startsWith('OK|')) return { ok: true, value: text.slice(3), via: 'Photoshop.exe -r' };
            if (text.startsWith('ERROR|')) return { ok: false, error: text.slice(6) };
            return { ok: false, error: text || 'Photoshop 脚本返回空结果' };
        }
        await sleep(400);
    }
    return { ok: false, error: `等待 Photoshop 执行脚本超时（${Math.round(timeoutMs / 1000)} 秒）。请确认 Photoshop 已正常启动且没有待处理的登录/激活/更新弹窗，然后重试。` };
}

async function runPhotoshopJs(exePath, jsx, outputRoot, timeoutMs) {
    const com = await runPhotoshopCom(jsx, timeoutMs);
    const parsed = parsePsOutput(com);
    if (parsed.ok) return { ...parsed, via: 'COM/ExtendScript' };
    // Some local/portable Photoshop installs do not register their COM class.
    // Try the file-based official -r switch before reporting failure.
    const bridge = await runPhotoshopFileBridge(exePath, jsx, outputRoot, timeoutMs);
    if (bridge.ok) return bridge;
    return { ok: false, error: `COM: ${parsed.error}；文件桥: ${bridge.error}` };
}

function parsePsOutput(r) {
    const out = `${r.stdout || ''}\n${r.stderr || ''}`;
    const ok = out.match(/MDC_PS_RESULT=([^\r\n]*)/);
    if (r.code === 0 && ok) return { ok: true, value: ok[1].trim() };
    const err = out.match(/MDC_PS_ERROR=([^\r\n]*)/);
    return { ok: false, error: (err ? err[1] : out.trim() || `PowerShell exit ${r.code}`).slice(0, 1200) };
}

async function photoshopPing(exePath, outputRoot) {
    const parsed = await runPhotoshopJs(exePath, 'String(app.version) + "|docs=" + app.documents.length;', outputRoot, 120000);
    if (!parsed.ok) throw new Error(`Photoshop ExtendScript 调用失败：${parsed.error}`);
    return { message: `Photoshop ExtendScript 接口正常（${parsed.via}）：version|docs = ${parsed.value}` };
}

async function photoshopExportLayers(exePath, outputRoot) {
    const outDir = path.join(outputRoot, 'photoshop', `layers-${timestamp()}`);
    fs.mkdirSync(outDir, { recursive: true });
    const jsx = `(function () {
    var outDir = new Folder(${jsString(outDir)});
    if (!outDir.exists) outDir.create();
    if (app.documents.length === 0) return "ERROR|no-open-document";
    var doc = app.activeDocument;
    var oldDialogs = app.displayDialogs;
    app.displayDialogs = DialogModes.NO;
    var vis = [];
    for (var i = 0; i < doc.layers.length; i++) vis.push(doc.layers[i].visible);
    var count = 0;
    var errors = [];
    try {
        for (var k = 0; k < doc.layers.length; k++) {
            if (!vis[k]) continue;
            for (var j = 0; j < doc.layers.length; j++) doc.layers[j].visible = (j === k);
            var opts = new ExportOptionsSaveForWeb();
            opts.format = SaveDocumentType.PNG;
            opts.PNG8 = false;
            opts.transparency = true;
            opts.interlaced = false;
            opts.includeProfile = true;
            var safe = String(doc.layers[k].name).replace(/[\\\\\\/:*?"<>|]/g, "_").slice(0, 80);
            var file = new File(outDir.fsName + "/" + ("000" + (k + 1)).slice(-3) + "_" + safe + ".png");
            doc.exportDocument(file, ExportType.SAVEFORWEB, opts);
            count++;
        }
    } catch (e) {
        errors.push(String(e));
    } finally {
        for (var m = 0; m < doc.layers.length; m++) doc.layers[m].visible = vis[m];
        app.displayDialogs = oldDialogs;
    }
    return "OK|count=" + count + "|dir=" + outDir.fsName + (errors.length ? "|errors=" + errors.join("; ") : "");
})();`;
    const parsed = await runPhotoshopJs(exePath, jsx, outputRoot, 180000);
    if (!parsed.ok) throw new Error(`Photoshop 导出失败：${parsed.error}`);
    if (parsed.value.startsWith('ERROR|')) {
        const why = parsed.value === 'ERROR|no-open-document' ? 'Photoshop 中没有打开的文档，请先打开一个你有权处理的 PSD/图片文档。' : `ExtendScript 返回错误：${parsed.value}`;
        throw new Error(why);
    }
    const m = /count=(\d+)/.exec(parsed.value);
    const count = m ? Number(m[1]) : 0;
    if (!count) throw new Error('没有导出任何可见图层（当前文档可能没有可见顶层图层）。');
    return { message: `已导出 ${count} 个可见顶层图层 PNG（未修改保存原文档）。`, path: outDir };
}

function generatePremiereInventoryScript(outputRoot) {
    const dir = path.join(outputRoot, 'premiere');
    fs.mkdirSync(dir, { recursive: true });
    const scriptFile = path.join(dir, 'export_project_media_list.jsx');
    const reportFile = path.join(dir, 'premiere-project-inventory.txt');
    const jsx = `/* download-web-videos 0.5.1 by 天佑 - Premiere Pro project inventory (read-only official ExtendScript) */
(function () {
    var report = new File(${jsString(reportFile)});
    report.encoding = "UTF-8";
    var lines = [];
    lines.push("download-web-videos - Premiere Pro Project Inventory");
    lines.push("Generated: " + (new Date()).toString());
    try { lines.push("Project: " + (app.project.path || "(unsaved project)")); } catch (e) { lines.push("Project: (unavailable)"); }
    lines.push("");
    var itemCount = 0;
    function walk(item, depth) {
        var pad = "";
        for (var q = 0; q < depth; q++) pad += "  ";
        var name = "(unnamed)";
        var mediaPath = "";
        try { name = String(item.name); } catch (_) {}
        try { if (typeof item.getMediaPath === "function") mediaPath = String(item.getMediaPath() || ""); } catch (_) {}
        lines.push(pad + "- " + name + (mediaPath ? "\\n" + pad + "  path: " + mediaPath : ""));
        itemCount++;
        try {
            var kids = item.children;
            if (kids && kids.numItems) {
                for (var i = 0; i < kids.numItems; i++) walk(kids[i], depth + 1);
            }
        } catch (_) {}
    }
    try {
        var root = app.project.rootItem;
        for (var r = 0; r < root.children.numItems; r++) walk(root.children[r], 1);
    } catch (e) { lines.push("walk error: " + e); }
    lines.push("");
    lines.push("Sequences:");
    try {
        var seqs = app.project.sequences;
        for (var s = 0; s < seqs.numSequences; s++) {
            var seq = seqs[s];
            try { lines.push("- " + seq.name + " | videoTracks=" + seq.videoTracks.numTracks + " | audioTracks=" + seq.audioTracks.numTracks + " | end=" + seq.end); } catch (_) { lines.push("- " + seq.name); }
        }
    } catch (e) { lines.push("sequence error: " + e); }
    lines.push("");
    lines.push("Total project items: " + itemCount);
    if (!report.open("w")) { alert("无法写入清单文件： " + report.error); return "ERROR"; }
    report.write(lines.join("\\n"));
    report.close();
    alert("Premiere 工程素材清单已生成：\\n" + report.fsName + "\\n请使用 文件 → 脚本 → 运行脚本 执行本文件。".replace("请使用 文件 → 脚本 → 运行脚本 执行本文件。", ""));
    return "OK";
})();`;
    fs.writeFileSync(scriptFile, '\uFEFF' + jsx, 'utf8');
    return {
        message: '已生成 Premiere Pro 官方 ExtendScript 工程素材清单脚本（只读项目，不修改工程）。请在 Premiere 中通过“文件 → 脚本 → 运行脚本”选择它。',
        path: dir,
        scriptPath: scriptFile,
        steps: [
            '打开 Premiere Pro 并载入要整理的工程。',
            '菜单：文件 → 脚本 → 运行脚本（File → Scripts → Run Script File）。',
            `选择脚本：${scriptFile}`,
            `运行后清单输出到：${reportFile}`,
        ],
    };
}

function generateLightroomPlugin(outputRoot) {
    const root = path.join(outputRoot, 'lightroom');
    const pluginDir = path.join(root, 'download-web-videos-originals.lrplugin');
    fs.mkdirSync(pluginDir, { recursive: true });
    const info = `return {
    LrSdkVersion = 6.0,
    LrSdkMinimumVersion = 6.0,
    LrToolkitIdentifier = 'local.downloadwebvideos.exportoriginals',
    LrPluginName = 'download-web-videos - Export Originals',
    VERSION = { major = 1, minor = 0, revision = 0, build = 1 },
    LrLibraryMenuItems = {
        {
            title = 'download-web-videos: 导出所选照片的原件副本',
            file = 'ExportOriginals.lua',
        },
    },
};
`;
    const lua = `-- download-web-videos 0.5.1 by 天佑 - Lightroom SDK plugin
-- Exports original-format copies of the currently selected photos to a separate folder.
local LrApplication = import 'LrApplication'
local LrTasks = import 'LrTasks'
local LrDialogs = import 'LrDialogs'
local LrExportSession = import 'LrExportSession'
local LrFileUtils = import 'LrFileUtils'
local LrPathUtils = import 'LrPathUtils'

LrTasks.startAsyncTask(function()
    local catalog = LrApplication.activeCatalog()
    local photos = catalog:getTargetPhotos()
    if not photos or #photos == 0 then
        LrDialogs.message('download-web-videos', '请先在资料库中选择要导出的照片。', 'warning')
        return
    end
    local dest = LrPathUtils.child(LrPathUtils.getStandardFilePath('pictures'), 'download-web-videos-Lightroom-Originals')
    LrFileUtils.createAllDirectories(dest)
    local exportSettings = {
        LR_export_destinationType = 'specificFolder',
        LR_export_destinationPathPrefix = dest,
        LR_export_useSubfolder = false,
        LR_format = 'ORIGINAL',
        LR_export_useWatermark = false,
        LR_collisionHandling = 'rename',
        LR_renamingTokensOn = false,
    }
    local ok, err = LrTasks.pcall(function()
        local session = LrExportSession { photosToExport = photos, exportSettings = exportSettings }
        local count = 0
        local failed = 0
        for i, rendition in session:renditions { stopIfCanceled = true } do
            local success, pathOrMessage = rendition:waitForRender()
            if success then count = count + 1 else failed = failed + 1 end
        end
        LrDialogs.message('download-web-videos', '已导出 ' .. count .. ' 张原件副本，失败 ' .. failed .. ' 张。\\n保存位置：\\n' .. dest, 'info')
    end)
    if not ok then
        LrDialogs.message('download-web-videos', '导出失败：' .. tostring(err), 'critical')
    end
end)
`;
    fs.writeFileSync(path.join(pluginDir, 'Info.lua'), info, 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'ExportOriginals.lua'), lua, 'utf8');
    return {
        message: '已生成 Lightroom SDK 原件导出插件。请在 Lightroom 的“文件 → 增效工具管理器”中添加该插件，然后在“图库 → 增效工具附加功能”运行（仅导出你有权处理的照片原件副本）。',
        path: pluginDir,
        steps: [
            '打开 Lightroom / Lightroom Classic。',
            '文件 → 增效工具管理器 → 添加，选择生成的 .lrplugin 文件夹。',
            '在资料库选择照片，然后：图库 → 增效工具附加功能 → download-web-videos: 导出所选照片的原件副本。',
            "输出目录：当前用户“图片”目录下的 download-web-videos-Lightroom-Originals（由插件创建）。",
        ],
    };
}

async function focusApp(exePath) {
    const script = [
        '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
        '$exe = ' + psQuote(exePath),
        '$p = Get-Process | Where-Object { $_.Path -ieq $exe -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1',
        'if (-not $p) { Write-Output "NO_WINDOW"; exit 2 }',
        '$ws = New-Object -ComObject WScript.Shell',
        '$ok = $ws.AppActivate([int]$p.Id)',
        'Write-Output ("FOCUS=" + $ok + "|pid=" + $p.Id + "|title=" + $p.MainWindowTitle)',
    ].join('\n');
    const r = await runPowerShell(script, 15000);
    if (r.code !== 0) throw new Error(r.stdout.trim() === 'NO_WINDOW' ? '没有找到该软件的可见窗口，请先点击“启动软件”。' : (r.stderr || r.stdout || `exit ${r.code}`).trim());
    return { message: `已请求聚焦窗口：${r.stdout.trim()}` };
}

function registerAutomation({ ipcMain, shell, appHome, ensureAllowed }) {
    const outputRoot = path.join(appHome, 'automation-output');
    let pathOverrides = {};
    try {
        const overrideFile = path.join(appHome, 'data', 'automation-paths.json');
        if (fs.existsSync(overrideFile)) {
            // Strip UTF-8 BOM: Windows PowerShell 5's Set-Content/Out-File add one by default.
            const rawOverride = fs.readFileSync(overrideFile, 'utf8').replace(/^\uFEFF/, '');
            pathOverrides = JSON.parse(rawOverride) || {};
        }
    } catch (_) { /* optional, ignored local override file */ }

    function detectOne(meta, candidates) {
        const exe = findFirst(candidates);
        return {
            ...meta,
            installed: !!exe,
            path: exe || null,
            actions: (ACTIONS[meta.id] || []).map((a) => ({
                ...a,
                // Premiere/Lightroom script generators work even without the app installed;
                // Photoshop COM actions and all UI launch/focus actions need a real executable.
                available: a.kind === 'official' ? (meta.id === 'photoshop' ? !!exe : true) : !!exe,
            })),
        };
    }

    function catalog() {
        const candidates = buildExecutableCandidates(pathOverrides);
        return { apps: APP_META.map((m) => detectOne(m, candidates[m.id] || [])), outputRoot };
    }

    function launchApp(exe) {
        const child = spawn(exe, [], { detached: true, stdio: 'ignore', cwd: path.dirname(exe), windowsHide: false });
        child.unref();
        return child.pid;
    }

    ipcMain.handle('automation:get-catalog', () => catalog());

    ipcMain.handle('automation:run', async (_event, payload) => {
        try {
            ensureAllowed();
            const appId = String(payload && payload.appId || '');
            const actionId = String(payload && payload.actionId || '');
            const meta = APP_META.find((m) => m.id === appId);
            const action = (ACTIONS[appId] || []).find((a) => a.id === actionId);
            if (!meta || !action) return { ok: false, error: '未知的自动化动作' };
            if (action.kind === 'official' && action.confirm && payload.confirmed !== true) {
                return { ok: false, error: '该动作需要用户确认后执行', needsConfirm: action.confirm };
            }
            const detected = detectOne(meta, buildExecutableCandidates(pathOverrides)[appId] || []);
            let result;
            if (appId === 'photoshop' && actionId === 'ping') result = await photoshopPing(detected.path, outputRoot);
            else if (appId === 'photoshop' && actionId === 'export_layers') result = await photoshopExportLayers(detected.path, outputRoot);
            else if (appId === 'premiere' && actionId === 'generate_inventory_script') result = generatePremiereInventoryScript(outputRoot);
            else if (appId === 'lightroom' && actionId === 'generate_plugin') result = generateLightroomPlugin(outputRoot);
            else if (action.kind === 'launch' || action.kind === 'ui') {
                if (!detected.installed) return { ok: false, error: `未检测到 ${meta.name} 安装路径。可设置环境变量 MDC_${appId.toUpperCase()}_PATH 或 data/automation-paths.json 后重试。` };
                if (actionId === 'launch') {
                    const pid = launchApp(detected.path);
                    result = { message: `已启动 ${meta.name}（pid=${pid}）。请在该软件中登录你本人的账号；任何 VIP/付费导出仍需账号本身具备权限。` };
                } else if (actionId === 'focus') {
                    result = await focusApp(detected.path);
                } else {
                    throw new Error('该桌面动作尚未实现');
                }
            } else {
                throw new Error('该动作尚未实现');
            }
            fs.mkdirSync(outputRoot, { recursive: true });
            return { ok: true, ...result };
        } catch (err) {
            return { ok: false, error: err && err.message ? err.message : String(err) };
        }
    });

    ipcMain.handle('automation:open-output', async () => {
        try {
            ensureAllowed();
            fs.mkdirSync(outputRoot, { recursive: true });
            const err = await shell.openPath(outputRoot);
            return err ? { ok: false, error: err } : { ok: true };
        } catch (err) { return { ok: false, error: err.message }; }
    });

    ipcMain.handle('automation:open-path', async (_event, target) => {
        try {
            ensureAllowed();
            if (typeof target !== 'string') return { ok: false, error: '路径无效' };
            const resolved = path.resolve(target);
            const rootResolved = path.resolve(outputRoot);
            if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) return { ok: false, error: '仅允许打开自动化输出目录内的文件' };
            if (!fs.existsSync(resolved)) return { ok: false, error: '输出不存在，可能尚未生成' };
            const err = await shell.openPath(resolved);
            return err ? { ok: false, error: err } : { ok: true };
        } catch (err) { return { ok: false, error: err.message }; }
    });
}

module.exports = {
    registerAutomation,
    // Exported for the repository's Node-based contract tests (not exposed to renderers).
    __test: { photoshopPing, photoshopExportLayers, generatePremiereInventoryScript, generateLightroomPlugin },
};
