'use strict';

/**
 * download-web-videos 0.5.1 — 作者：天佑
 * Dual engine:
 *   1) yt-dlp network downloader (preferred, supports 1000+ sites, HLS/DASH/direct URLs)
 *   2) MSE capture fallback through preload injection, with ffmpeg auto-mux
 */

const { app, BrowserWindow, ipcMain, dialog, shell, session, Menu, protocol } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { normalizeInputToUrl, canonicalizeForYtDlp } = require('./url-utils.js');
const { registerAutomation } = require('./automation.js');
const {
    DISCLAIMER_VERSION,
    DISCLAIMER_TITLE,
    DISCLAIMER_EFFECTIVE_DATE,
    DISCLAIMER_PARAGRAPHS,
} = require('./legal-text.js');

const APP_DIR = path.dirname(process.execPath);
const ROOT_DIR = path.resolve(APP_DIR, '..');
const APP_HOME = process.env.MDC_HOME ? path.resolve(process.env.MDC_HOME) : ROOT_DIR;
const DATA_DIR = path.join(APP_HOME, 'data');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const CAPTURE_DIR = path.join(DATA_DIR, 'captures');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const BIN_DIR = process.env.MDC_BIN_DIR || path.join(process.resourcesPath, 'bin');
const APP_ICON = path.join(__dirname, 'assets', 'icon.ico');
const TEST_MODE = process.env.MDC_TEST_MODE === '1';
const LEGAL_FILE = path.join(DATA_DIR, 'legal-acceptance.json');
const DISCLAIMER_HASH = crypto.createHash('sha256')
    .update(JSON.stringify({ version: DISCLAIMER_VERSION, title: DISCLAIMER_TITLE, paragraphs: DISCLAIMER_PARAGRAPHS }))
    .digest('hex');

for (const dir of [DATA_DIR, LOG_DIR, CAPTURE_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
}
// Keep Chromium profile/cache off the C: drive and inside this portable build.
app.setPath('userData', DATA_DIR);
app.setName('download-web-videos');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');

const TOOL_PATHS = {
    ytDlp: path.join(BIN_DIR, 'yt-dlp.exe'),
    ffmpeg: path.join(BIN_DIR, 'ffmpeg.exe'),
    ffprobe: path.join(BIN_DIR, 'ffprobe.exe'),
};

const QUALITY_LABELS = {
    best: '最佳画质',
    '2160': '4K / 2160p',
    '1080': '1080p',
    '720': '720p',
    '480': '480p',
    '360': '360p',
    audio: '仅音频 (MP3)',
};

const QUALITY_FORMATS = {
    best: 'bestvideo*+bestaudio/best',
    '2160': 'bestvideo[height<=2160]+bestaudio/best[height<=2160]/best',
    '1080': 'bestvideo[height<=1080]+bestaudio/best[height<=1080]/best',
    '720': 'bestvideo[height<=720]+bestaudio/best[height<=720]/best',
    '480': 'bestvideo[height<=480]+bestaudio/best[height<=480]/best',
    '360': 'bestvideo[height<=360]+bestaudio/best[height<=360]/best',
    audio: 'bestaudio/best',
};

const COOKIE_SOURCES = new Set(['none', 'chrome', 'edge', 'firefox', 'brave', 'opera', 'vivaldi']);
const UID_RE = /^[0-9a-f]{32}$/;
const STATUS_ACTIVE = new Set(['downloading', 'capturing', 'processing']);

const DEFAULT_SETTINGS = {
    downloadDir: path.join(APP_HOME, 'downloads'),
    quality: 'best',
    playlist: false,
    subtitles: false,
    cookies: 'none',
    keepBuffering: true,
};

let settings = { ...DEFAULT_SETTINGS };
let tasks = [];
const taskById = new Map();
let taskSeq = 0;
let activeTask = null;
let mainWindow = null;
let quitting = false;
let quitWhenIdle = false;
let broadcastTimer = null;
let historySaveTimer = null;
let injectSource = '';
let toolInfo = {
    ytDlp: { ok: false, path: TOOL_PATHS.ytDlp, version: '' },
    ffmpeg: { ok: false, path: TOOL_PATHS.ffmpeg, version: '' },
    ffprobe: { ok: false, path: TOOL_PATHS.ffprobe, version: '' },
};
let legalRecord = null;
let automationWindow = null;
let helpWindow = null;

// webContents.id -> capture task
const captureSenders = new Map();

// ---------------------------------------------------------------------------
// Basic helpers
// ---------------------------------------------------------------------------

function logLine(message) {
    try {
        fs.appendFileSync(path.join(LOG_DIR, 'app.log'), `[${new Date().toISOString()}] ${message}\n`);
    } catch (_) { /* logging must never break the app */ }
}

function taskLog(task, message) {
    if (!task) return;
    try {
        fs.appendFileSync(path.join(LOG_DIR, `task-${task.id}.log`), `[${new Date().toISOString()}] ${message}\n`);
    } catch (_) { /* ignore */ }
}

function readJsonSafe(file, fallback) {
    try {
        if (fs.existsSync(file)) {
            return JSON.parse(fs.readFileSync(file, 'utf8'));
        }
    } catch (err) {
        logLine(`readJsonSafe(${file}) failed: ${err.message}`);
    }
    return fallback;
}

function writeJsonAtomic(file, obj) {
    try {
        const temp = `${file}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(obj, null, 2), 'utf8');
        fs.renameSync(temp, file);
    } catch (err) {
        logLine(`writeJsonAtomic(${file}) failed: ${err.message}`);
    }
}

function loadLegal() {
    legalRecord = readJsonSafe(LEGAL_FILE, null);
}

function isLegalAccepted() {
    if (TEST_MODE) return true; // automated headless smoke tests never show a dialog
    return !!(legalRecord && legalRecord.accepted === true && legalRecord.version === DISCLAIMER_VERSION && legalRecord.hash === DISCLAIMER_HASH);
}

function legalState() {
    return {
        version: DISCLAIMER_VERSION,
        title: DISCLAIMER_TITLE,
        effectiveDate: DISCLAIMER_EFFECTIVE_DATE,
        paragraphs: DISCLAIMER_PARAGRAPHS,
        hash: DISCLAIMER_HASH,
        accepted: isLegalAccepted(),
        acceptedAt: legalRecord && legalRecord.accepted ? legalRecord.acceptedAt : null,
    };
}

function requireLegalAccepted() {
    if (!isLegalAccepted()) throw new Error('请先阅读并同意首次启动的《使用须知与免责声明》');
}

function normalizeSettings(input) {
    const src = input && typeof input === 'object' ? input : {};
    const out = { ...DEFAULT_SETTINGS };
    if (typeof src.downloadDir === 'string' && src.downloadDir.trim()) {
        out.downloadDir = path.resolve(src.downloadDir.trim());
    }
    if (Object.prototype.hasOwnProperty.call(QUALITY_FORMATS, src.quality)) out.quality = src.quality;
    if (typeof src.playlist === 'boolean') out.playlist = src.playlist;
    if (typeof src.subtitles === 'boolean') out.subtitles = src.subtitles;
    if (typeof src.cookies === 'string' && COOKIE_SOURCES.has(src.cookies)) out.cookies = src.cookies;
    if (typeof src.keepBuffering === 'boolean') out.keepBuffering = src.keepBuffering;
    return out;
}

function loadSettings() {
    settings = normalizeSettings(readJsonSafe(SETTINGS_FILE, DEFAULT_SETTINGS));
    try {
        fs.mkdirSync(settings.downloadDir, { recursive: true });
    } catch (err) {
        logLine(`cannot create default download dir: ${err.message}`);
        settings.downloadDir = DEFAULT_SETTINGS.downloadDir;
    }
}

function saveSettings() {
    writeJsonAtomic(SETTINGS_FILE, settings);
}

function cleanAnsi(text) {
    return String(text == null ? '' : text).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatBytes(n) {
    if (!Number.isFinite(n)) return '';
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let value = Math.max(0, n);
    let idx = 0;
    while (value >= 1024 && idx < units.length - 1) {
        value /= 1024;
        idx += 1;
    }
    return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

function formatSpeed(bytesPerSecond) {
    if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '';
    return `${formatBytes(bytesPerSecond)}/s`;
}

function formatEta(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '';
    const total = Math.round(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function sanitizeFilename(name, fallback = 'video') {
    let out = String(name || '')
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[. ]+$/g, '');
    if (!out) out = fallback;
    if (out.length > 100) out = out.slice(0, 100).trim();
    return out || fallback;
}

function uniqueOutputPath(dir, base, ext) {
    let candidate = path.join(dir, `${base}${ext}`);
    let i = 2;
    while (fs.existsSync(candidate)) {
        candidate = path.join(dir, `${base} (${i})${ext}`);
        i += 1;
    }
    return candidate;
}

function isInside(parent, child) {
    const rel = path.relative(path.resolve(parent), path.resolve(child));
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// ---------------------------------------------------------------------------
// Tool discovery
// ---------------------------------------------------------------------------

function detectTools() {
    const checks = [
        ['ytDlp', ['--version'], (line) => line.trim()],
        ['ffmpeg', ['-version'], (line) => line.trim()],
        ['ffprobe', ['-version'], (line) => line.trim()],
    ];
    for (const [key, args, pick] of checks) {
        const exe = TOOL_PATHS[key];
        const info = { ok: false, path: exe, version: '' };
        try {
            if (fs.existsSync(exe)) {
                const r = spawnSync(exe, args, { windowsHide: true, timeout: 15000, encoding: 'utf8' });
                const text = cleanAnsi(`${r.stdout || ''}\n${r.stderr || ''}`).trim();
                const first = text.split(/\r?\n/).find((x) => x.trim()) || '';
                if (r.status === 0 && first) {
                    info.ok = true;
                    info.version = pick(first);
                } else {
                    info.version = `检测失败 (exit ${r.status})`;
                }
            } else {
                info.version = '文件不存在';
            }
        } catch (err) {
            info.version = `检测失败: ${err.message}`;
        }
        toolInfo[key] = info;
        logLine(`tool ${key}: ok=${info.ok} version=${info.version} path=${exe}`);
    }
}

// ---------------------------------------------------------------------------
// Task model, persistence & broadcasting
// ---------------------------------------------------------------------------

function isSettled(status) {
    return status === 'done' || status === 'error' || status === 'canceled';
}

function publicTask(task) {
    const out = {
        id: task.id,
        type: task.type,
        url: task.url,
        quality: task.quality || null,
        title: task.title,
        status: task.status,
        progress: task.progress == null ? null : Math.round(task.progress * 10) / 10,
        speed: task.speed || '',
        eta: task.eta || '',
        downloadedBytes: task.downloadedBytes || 0,
        totalBytes: task.totalBytes || 0,
        chunks: task.chunks || 0,
        files: Array.isArray(task.files) ? task.files.slice() : [],
        file: task.file || (Array.isArray(task.files) && task.files.length ? task.files[0] : null),
        error: task.error || null,
        note: task.note || null,
        mediaEnded: !!task._mediaEndedAt,
        fallbackFrom: task._fallbackFrom || null,
        createdAt: task.createdAt,
        startedAt: task.startedAt || null,
        finishedAt: task.finishedAt || null,
    };
    if (task.status === 'error' && Array.isArray(task._errorDetails) && task._errorDetails.length) {
        out.errorDetails = task._errorDetails.slice(-5);
    }
    return out;
}

function buildState() {
    return {
        appVersion: app.getVersion(),
        tasks: tasks.map(publicTask),
        settings: { ...settings },
        tools: toolInfo,
        active: activeTask ? activeTask.id : null,
        legalAccepted: isLegalAccepted(),
    };
}

function broadcastState() {
    if (broadcastTimer) {
        clearTimeout(broadcastTimer);
        broadcastTimer = null;
    }
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('state:update', buildState());
    }
}

function scheduleBroadcast() {
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(() => {
        broadcastTimer = null;
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
            mainWindow.webContents.send('state:update', buildState());
        }
    }, 150);
}

function saveHistoryNow() {
    const settled = tasks.filter((t) => isSettled(t.status)).slice(-100).map(publicTask);
    writeJsonAtomic(HISTORY_FILE, settled);
}

function scheduleHistorySave() {
    if (historySaveTimer) clearTimeout(historySaveTimer);
    historySaveTimer = setTimeout(() => {
        historySaveTimer = null;
        saveHistoryNow();
    }, 250);
}

function bracketKey(filePath) {
    const m = /\[([^\[\]\\/]+)\](\.[A-Za-z0-9]{1,10})$/u.exec(String(filePath || ''));
    return m ? { id: m[1], suffix: m[0].toLowerCase() } : null;
}

/**
 * Older 0.3.0 builds decoded yt-dlp's GBK console output as UTF-8, leaving U+FFFD
 * characters in the recorded title/path while the real file on disk kept its proper
 * Unicode name. Recover the actual path by the stable "[<yt-dlp id>].<ext>" suffix.
 */
function repairTaskFile(task) {
    if (!task || task.type !== 'download') return false;
    let changed = false;
    const files = Array.isArray(task.files) ? task.files.slice() : [];
    if (task.file && !files.includes(task.file)) files.push(task.file);

    const dirCache = new Map();
    const listFiles = (dir) => {
        const key = String(dir || '').toLowerCase();
        if (dirCache.has(key)) return dirCache.get(key);
        let entries = [];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true })
                .filter((entry) => entry.isFile())
                .map((entry) => ({ name: entry.name, path: path.join(dir, entry.name) }));
        } catch (_) { /* directory may not exist anymore */ }
        dirCache.set(key, entries);
        return entries;
    };

    for (let i = 0; i < files.length; i += 1) {
        const recorded = files[i];
        if (typeof recorded !== 'string' || !recorded || fs.existsSync(recorded)) continue;
        const key = bracketKey(recorded);
        if (!key) continue;
        const dirs = [settings.downloadDir, path.dirname(recorded)];
        const candidates = [];
        for (const dir of [...new Set(dirs)]) {
            for (const entry of listFiles(dir)) {
                if (entry.name.toLowerCase().endsWith(key.suffix)) candidates.push(entry);
            }
        }
        if (!candidates.length) continue;
        const targetTime = Number(task.finishedAt) || Number(task.createdAt) || Date.now();
        candidates.sort((a, b) => {
            let da = Math.abs((fs.statSync(a.path).mtimeMs || 0) - targetTime);
            let db = Math.abs((fs.statSync(b.path).mtimeMs || 0) - targetTime);
            return da - db;
        });
        taskLog(task, `repair path for [${key.id}]: ${recorded} -> ${candidates[0].path}`);
        files[i] = candidates[0].path;
        changed = true;
    }

    const uniqueFiles = [...new Set(files)];
    if (uniqueFiles.length !== (task.files || []).length) changed = true;
    task.files = uniqueFiles;

    const existing = uniqueFiles.find((p) => fs.existsSync(p));
    if (existing && task.file !== existing) {
        task.file = existing;
        changed = true;
    }
    if (existing) {
        const actualName = path.basename(existing);
        const m = /^(.*)\s+\[([^\[\]]+)\]\.[^.]+$/u.exec(actualName);
        if (m) {
            const cleanTitle = m[1].trim();
            const isBrokenTitle = task.title.includes('\uFFFD');
            let isHostnameTitle = false;
            try { isHostnameTitle = task.title === new URL(task.url).hostname; } catch (_) { /* ignore */ }
            if (cleanTitle && (isBrokenTitle || isHostnameTitle)) {
                task.title = cleanTitle;
                changed = true;
            }
        }
    }
    return changed;
}

function loadHistory() {
    const arr = readJsonSafe(HISTORY_FILE, []);
    if (!Array.isArray(arr)) return;
    let repaired = false;
    for (const raw of arr.slice(-100)) {
        if (!raw || typeof raw.id !== 'string' || !raw.title || !raw.url) continue;
        const task = {
            id: raw.id,
            type: raw.type === 'capture' ? 'capture' : 'download',
            url: String(raw.url),
            quality: raw.quality || 'best',
            title: String(raw.title),
            status: isSettled(raw.status) ? raw.status : 'error',
            progress: raw.status === 'done' ? 100 : raw.progress,
            speed: '',
            eta: '',
            downloadedBytes: Number(raw.downloadedBytes) || 0,
            totalBytes: Number(raw.totalBytes) || 0,
            chunks: Number(raw.chunks) || 0,
            files: Array.isArray(raw.files) ? raw.files.filter((p) => typeof p === 'string') : [],
            file: raw.file || null,
            error: raw.error || (isSettled(raw.status) ? null : '上次运行中断，任务未完成'),
            note: raw.note || null,
            createdAt: Number(raw.createdAt) || Date.now(),
            startedAt: raw.startedAt || null,
            finishedAt: raw.finishedAt || null,
            _settled: true,
            _restored: true,
        };
        tasks.push(task);
        taskById.set(task.id, task);
    }
    for (const task of tasks) {
        if (repairTaskFile(task)) repaired = true;
    }
    if (repaired) {
        saveHistoryNow();
        logLine('history file paths repaired after Unicode decoding fix');
    }
}

function makeTaskId() {
    taskSeq += 1;
    return `t${Date.now().toString(36)}${taskSeq.toString(36)}`;
}

function createTask(data) {
    const task = {
        id: makeTaskId(),
        type: data.type,
        url: data.url,
        quality: data.quality !== undefined ? data.quality : settings.quality,
        title: data.title || new URL(data.url).hostname || '媒体任务',
        status: 'queued',
        progress: null,
        speed: '',
        eta: '',
        downloadedBytes: 0,
        totalBytes: 0,
        chunks: 0,
        files: [],
        file: null,
        error: null,
        note: null,
        createdAt: Date.now(),
        startedAt: null,
        finishedAt: null,
        _proc: null,
        _cancelRequested: false,
        _settled: false,
    };
    tasks.push(task);
    taskById.set(task.id, task);
    logLine(`task created ${task.id} type=${task.type} quality=${task.quality} url=${task.url}`);
    broadcastState();
    return task;
}

function settleTask(task, status, extra = {}) {
    if (!task || task._settled) return;
    if (task._autoFinishTimer) {
        clearTimeout(task._autoFinishTimer);
        task._autoFinishTimer = null;
    }
    task._settled = true;
    task.status = status;
    task.finishedAt = Date.now();
    if (extra.error !== undefined) task.error = extra.error || null;
    if (extra.note !== undefined) task.note = extra.note || null;
    else if (status === 'error') task.note = null;
    if (extra.title) task.title = extra.title;
    if (Array.isArray(extra.files)) task.files = extra.files.slice();
    if (status === 'done') {
        task.progress = 100;
        task.speed = '';
        task.eta = '';
    } else {
        task.speed = '';
        task.eta = '';
    }
    if (task.files.length && !task.file) task.file = task.files[0];
    task._proc = null;
    if (activeTask === task) activeTask = null;
    logLine(`task settled ${task.id} status=${status}${task.error ? ' error=' + String(task.error).replace(/\r?\n/g, ' | ') : ''}`);
    taskLog(task, `SETTLED status=${status}${task.error ? ' error=' + task.error : ''}`);
    scheduleHistorySave();
    broadcastState();
    setImmediate(pumpQueue);
    maybeQuitIfIdle();
}

function maybeQuitIfIdle() {
    if (!quitWhenIdle || quitting) return;
    if (activeTask) return;
    const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
    if (wins.length === 0) app.quit();
}

// ---------------------------------------------------------------------------
// Queue: one active task at a time, strict FIFO
// ---------------------------------------------------------------------------

function pumpQueue() {
    if (quitting || activeTask) {
        maybeQuitIfIdle();
        return;
    }
    const next = tasks.find((t) => t.status === 'queued' && !t._settled);
    if (!next) {
        maybeQuitIfIdle();
        return;
    }
    activeTask = next;
    next.startedAt = Date.now();
    broadcastState();
    if (next.type === 'download') {
        next.status = 'downloading';
        broadcastState();
        runDownloadTask(next).catch((err) => {
            taskLog(next, `runDownloadTask threw: ${err.stack || err}`);
            if (!next._settled) settleTask(next, 'error', { error: `内部错误: ${err.message}` });
        });
    } else {
        next.status = 'capturing';
        broadcastState();
        startCaptureTask(next).catch((err) => {
            taskLog(next, `startCaptureTask threw: ${err.stack || err}`);
            if (!next._settled) settleTask(next, 'error', { error: `打开捕获窗口失败: ${err.message}` });
        });
    }
}

// ---------------------------------------------------------------------------
// yt-dlp engine
// ---------------------------------------------------------------------------

function buildYtDlpArgs(task) {
    const args = [
        '--newline',
        '--no-color',
        '--encoding', 'utf-8',
        '--progress',
        '--no-simulate',
        '--windows-filenames',
        '--ffmpeg-location', BIN_DIR,
        '--paths', settings.downloadDir,
        '--output', '%(title).120B [%(id)s].%(ext)s',
        '--print', 'before_dl:__MDC_TITLE__%(title)s',
        '--print', 'after_move:__MDC_FILE__%(filepath)s',
        '--progress-template', 'download:__MDC_PROGRESS__%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress._percent_str)s',
    ];
    if (settings.playlist) args.push('--yes-playlist');
    else args.push('--no-playlist');
    if (settings.subtitles) {
        args.push('--write-subs', '--write-auto-subs', '--sub-langs', 'zh-Hans,zh-CN,zh,en');
    }
    if (settings.cookies && settings.cookies !== 'none') {
        args.push('--cookies-from-browser', settings.cookies);
    }
    if (task.quality === 'audio') {
        args.push('--extract-audio', '--audio-format', 'mp3', '--audio-quality', '0');
    }
    args.push('--format', QUALITY_FORMATS[task.quality] || QUALITY_FORMATS.best);
    args.push(canonicalizeForYtDlp(task.url));
    return args;
}

function parseNumber(value) {
    if (value == null) return null;
    const s = String(value).trim();
    if (!s || s === 'NA' || s === 'None' || s === 'N/A') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
}

function parseProgressLine(task, payload) {
    const parts = payload.split('|');
    const downloaded = parseNumber(parts[0]);
    const totalRaw = parseNumber(parts[1]);
    const totalEst = parseNumber(parts[2]);
    const speed = parseNumber(parts[3]);
    const eta = parseNumber(parts[4]);
    const percentStr = (parts[5] || '').replace('%', '').trim();
    const percentNum = parseFloat(percentStr);
    const total = (totalRaw && totalRaw > 0) ? totalRaw : ((totalEst && totalEst > 0) ? totalEst : null);

    if (downloaded != null && downloaded >= 0) task.downloadedBytes = Math.round(downloaded);
    if (total) task.totalBytes = Math.round(total);
    let pct = null;
    if (task.totalBytes > 0) pct = (task.downloadedBytes / task.totalBytes) * 100;
    if ((pct == null || !Number.isFinite(pct)) && Number.isFinite(percentNum)) pct = percentNum;
    if (pct != null && Number.isFinite(pct)) {
        if (task.status === 'downloading') task.progress = Math.max(0, Math.min(100, pct));
    }
    task.speed = formatSpeed(speed);
    task.eta = formatEta(eta);
    scheduleBroadcast();
}

function killProcessTree(pid) {
    if (!pid) return;
    try {
        spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch (err) {
        logLine(`taskkill failed pid=${pid}: ${err.message}`);
    }
}

async function runDownloadTask(task) {
    if (!toolInfo.ytDlp.ok) {
        settleTask(task, 'error', { error: `yt-dlp 不可用：${toolInfo.ytDlp.version || '未找到'}（${TOOL_PATHS.ytDlp}）` });
        return;
    }
    try {
        fs.mkdirSync(settings.downloadDir, { recursive: true });
    } catch (err) {
        settleTask(task, 'error', { error: `无法创建下载目录：${err.message}` });
        return;
    }

    const args = buildYtDlpArgs(task);
    taskLog(task, `yt-dlp ${args.map((a) => /\s/.test(a) ? JSON.stringify(a) : a).join(' ')}`);
    task._errorDetails = [];

    let child;
    try {
        child = spawn(TOOL_PATHS.ytDlp, args, {
            windowsHide: true,
            cwd: settings.downloadDir,
            env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
        });
    } catch (err) {
        settleTask(task, 'error', { error: `启动 yt-dlp 失败：${err.message}` });
        return;
    }
    task._proc = child;

    const handleLine = (rawLine, streamName) => {
        const line = cleanAnsi(rawLine).replace(/\r+$/g, '').trimEnd();
        if (!line.trim()) return;

        if (line.startsWith('__MDC_TITLE__')) {
            const title = line.slice('__MDC_TITLE__'.length).trim();
            if (title && task.title !== title) {
                task.title = title;
                scheduleBroadcast();
            }
            return;
        }
        if (line.startsWith('__MDC_FILE__')) {
            let p = line.slice('__MDC_FILE__'.length).trim();
            if (p) {
                if (!path.isAbsolute(p)) p = path.resolve(settings.downloadDir, p);
                if (!task.files.includes(p)) task.files.push(p);
                task.file = task.files[0];
                scheduleBroadcast();
            }
            return;
        }
        if (line.startsWith('__MDC_PROGRESS__')) {
            parseProgressLine(task, line.slice('__MDC_PROGRESS__'.length));
            return;
        }

        taskLog(task, `[${streamName}] ${line}`);
        if (/\bERROR\b/i.test(line)) {
            task._errorDetails.push(line);
            if (task._errorDetails.length > 10) task._errorDetails.shift();
        }
    };

    let outRest = '';
    let errRest = '';
    const outDecoder = new StringDecoder('utf8');
    const errDecoder = new StringDecoder('utf8');
    child.stdout.on('data', (chunk) => {
        const combined = outRest + outDecoder.write(chunk);
        const lines = combined.split('\n');
        outRest = lines.pop();
        for (const line of lines) handleLine(line, 'stdout');
    });
    child.stderr.on('data', (chunk) => {
        const combined = errRest + errDecoder.write(chunk);
        const lines = combined.split('\n');
        errRest = lines.pop();
        for (const line of lines) handleLine(line, 'stderr');
    });
    child.stdout.on('end', () => {
        outRest += outDecoder.end();
        if (outRest) { handleLine(outRest, 'stdout'); outRest = ''; }
    });
    child.stderr.on('end', () => {
        errRest += errDecoder.end();
        if (errRest) { handleLine(errRest, 'stderr'); errRest = ''; }
    });

    const result = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => resolve({ code, signal }));
    }).catch((err) => ({ spawnError: err }));

    if (outRest) handleLine(outRest, 'stdout');
    if (errRest) handleLine(errRest, 'stderr');
    task._proc = null;

    if (result.spawnError) {
        settleTask(task, 'error', { error: `启动 yt-dlp 失败：${result.spawnError.message}` });
        return;
    }

    if (task._cancelRequested) {
        settleTask(task, 'canceled', { note: '已取消下载，未完成的临时文件可能保留在下载目录，可重新下载续传。' });
        return;
    }

    if (result.code === 0) {
        repairTaskFile(task);
        if (task.files.length === 0) {
            task.note = 'yt-dlp 已结束，但未解析到最终文件路径；请打开下载目录查看。';
        } else if (task.files.length > 1) {
            task.note = `完成，共生成 ${task.files.length} 个文件（播放列表或附加格式）。`;
        } else {
            task.note = '下载并合并完成';
        }
        settleTask(task, 'done');
    } else {
        const errorText = task._errorDetails.slice(-3).join('\n') || `yt-dlp 退出码 ${result.code}${result.signal ? ' / ' + result.signal : ''}`;
        if (shouldAutoFallbackToCapture(task, errorText)) {
            await switchToCaptureFallback(task, errorText);
            return;
        }
        settleTask(task, 'error', { error: errorText });
    }
}

function shouldAutoFallbackToCapture(task, errorText) {
    if (!task || task._fallbackTried) return false;
    const text = String(errorText || '');
    try {
        const host = new URL(task.url).hostname.toLowerCase();
        // These sites either change anti-bot responses frequently or have extractors that
        // currently fail on their desktop pages. The embedded browser is the reliable path.
        if (host === 'douyin.com' || host.endsWith('.douyin.com') || host.endsWith('.iesdouyin.com')) return true;
        if (host === 'iqiyi.com' || host.endsWith('.iqiyi.com')) return true;
        if (host === 'hongguoduanju.com' || host.endsWith('.hongguoduanju.com')) return true;
    } catch (_) { /* ignore malformed URLs, validated earlier */ }
    if (/unsupported url/i.test(text)) return true;
    // Douyin (and a few other sites) often demand fresh browser cookies before yt-dlp
    // can extract anything. The embedded browser has those cookies naturally, so use
    // the capture engine for this case instead of dead-ending at an error card.
    if (/\[douyin\]/i.test(text) && /(cookie|login|sign in|403|forbidden|fresh)/i.test(text)) return true;
    if (/(fresh cookies|cookies are needed|login required|sign in to confirm|confirm you.{0,20}not a bot)/i.test(text)) return true;
    return false;
}

async function switchToCaptureFallback(task, reasonText) {
    task._fallbackTried = true;
    task._fallbackFrom = 'download';
    task._fallbackNotice = /unsupported url/i.test(reasonText)
        ? 'yt-dlp 不支持该网址，已自动切换为网页捕获。'
        : 'yt-dlp 需要登录 Cookie 才能直接下载，已自动切换为网页捕获。';
    taskLog(task, `auto fallback to MSE capture: ${reasonText}`);
    logLine(`task ${task.id} auto fallback download->capture reason=${String(reasonText).replace(/\r?\n/g, ' | ')}`);
    task.type = 'capture';
    task.quality = null;
    task.error = null;
    task._errorDetails = [];
    task.progress = null;
    task.speed = '';
    task.eta = '';
    task.downloadedBytes = 0;
    task.totalBytes = 0;
    task.chunks = 0;
    task.files = [];
    task.file = null;
    task.status = 'capturing';
    task._keepBuffering = settings.keepBuffering !== false;
    // Reuse the original link the user gave us (modal/detail/short URL all work in Chromium).
    broadcastState();
    try {
        await startCaptureTask(task);
    } catch (err) {
        taskLog(task, `capture fallback failed to open: ${err.stack || err}`);
        settleTask(task, 'error', { error: `自动切换网页捕获失败：${err.message}` });
    }
}

// ---------------------------------------------------------------------------
// MSE capture engine
// ---------------------------------------------------------------------------

const INJECT_PATH = path.join(__dirname, 'capture-inject.js');

function capturePreferences() {
    return {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        backgroundThrottling: false,
        nodeIntegrationInSubFrames: true,
    };
}

function captureWorkingNote(task) {
    return `${task._fallbackNotice ? task._fallbackNotice + ' ' : ''}捕获中：正在按播放器缓冲速度实时写入分片。播放结束或缓冲完成后可点击“完成并合并”，也可关闭捕获窗口。`;
}

function clearCaptureAutoFinish(task) {
    if (task && task._autoFinishTimer) {
        clearTimeout(task._autoFinishTimer);
        task._autoFinishTimer = null;
    }
}

function finishCaptureTask(task, source = 'manual') {
    if (!task || task.type !== 'capture' || task.status !== 'capturing' || task._settled) return false;
    clearCaptureAutoFinish(task);
    task._finishRequested = true;
    task.note = '正在结束捕获并合并音视频…';
    taskLog(task, `finish capture requested source=${source} windows=${task._windows ? task._windows.size : 0}`);
    broadcastState();
    if (task._windows) {
        for (const win of [...task._windows]) {
            try { win.close(); } catch (_) { /* ignore */ }
        }
    }
    if ((!task._windows || task._windows.size === 0) && !task._closedHandled) {
        task._closedHandled = true;
        handleCaptureWindowsClosed(task);
    }
    return true;
}

function scheduleCaptureAutoFinish(task) {
    clearCaptureAutoFinish(task);
    task._autoFinishTimer = setTimeout(() => {
        task._autoFinishTimer = null;
        if (!task || task._settled || task.status !== 'capturing' || task._cancelRequested) return;
        if (!task._mediaEndedAt) return;
        if ((task._lastChunkAt || 0) > task._mediaEndedAt) return;
        taskLog(task, 'auto finish: playback ended and no new chunks for 10s');
        finishCaptureTask(task, 'auto-media-ended');
    }, 10000);
}

async function startCaptureTask(task) {
    if (typeof task._keepBuffering !== 'boolean') task._keepBuffering = settings.keepBuffering !== false;
    task._dir = path.join(CAPTURE_DIR, task.id);
    task._streams = new Map();
    task._windows = new Set();
    task._closingStarted = false;
    task._mediaEndedAt = 0;
    task._lastChunkAt = 0;
    task._streamEndHint = false;
    task._finishRequested = false;
    clearCaptureAutoFinish(task);
    fs.mkdirSync(task._dir, { recursive: true });
    task.note = captureWorkingNote(task);

    const win = new BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: 900,
        minHeight: 600,
        show: !TEST_MODE,
        title: `MSE 捕获 - ${task.title}`,
        autoHideMenuBar: true,
        backgroundColor: '#0b1020',
        icon: APP_ICON,
        webPreferences: capturePreferences(),
    });
    task._mainWin = win;
    wireCaptureWindow(win, task);
    logLine(`capture window ${win.webContents.id} loading ${task.url} task=${task.id}`);

    try {
        await win.loadURL(task.url);
    } catch (err) {
        taskLog(task, `loadURL rejected: ${err.message}`);
        // Keep the window open: Chromium may already show an error page; user can close it manually.
    }
}

function wireCaptureWindow(win, task) {
    const wc = win.webContents;
    const wcId = wc.id;
    task._windows.add(win);
    captureSenders.set(wcId, task);
    taskLog(task, `wire window id=${wcId}`);

    wc.setWindowOpenHandler((detail) => {
        const target = String(detail && detail.url || '');
        if (!/^(https?:\/\/|about:blank|blob:)/i.test(target)) {
            taskLog(task, `__MDC_MEDIA_EVENT__ BLOCKED_CUSTOM_SCHEME window.open ${target.slice(0, 180)}`);
            return { action: 'deny' };
        }
        return {
            action: 'allow',
            overrideBrowserWindowOptions: {
                width: 1200,
                height: 800,
                minWidth: 600,
                minHeight: 400,
                autoHideMenuBar: true,
                backgroundColor: '#0b1020',
                icon: APP_ICON,
                webPreferences: capturePreferences(),
            },
        };
    });

    wc.on('will-navigate', (event, target) => {
        if (!/^(https?:\/\/|about:blank|file:\/\/)/i.test(String(target || ''))) {
            event.preventDefault();
            taskLog(task, `__MDC_MEDIA_EVENT__ BLOCKED_CUSTOM_SCHEME will-navigate ${String(target).slice(0, 180)}`);
        }
    });
    wc.on('will-redirect', (event, target) => {
        if (!/^(https?:\/\/|about:blank)/i.test(String(target || ''))) {
            event.preventDefault();
            taskLog(task, `__MDC_MEDIA_EVENT__ BLOCKED_CUSTOM_SCHEME will-redirect ${String(target).slice(0, 180)}`);
        }
    });

    wc.on('did-create-window', (child) => {
        wireCaptureWindow(child, task);
    });

    wc.on('page-title-updated', (_event, title) => {
        if (win === task._mainWin && title && title.trim() && title !== task.title) {
            task.title = title.trim();
            scheduleBroadcast();
        }
    });

    win.on('closed', () => {
        task._windows.delete(win);
        captureSenders.delete(wcId);
        taskLog(task, `window closed id=${wcId}, remaining=${task._windows.size}`);
        if (task._windows.size === 0 && !task._closedHandled) {
            task._closedHandled = true;
            handleCaptureWindowsClosed(task);
        }
    });
}

function pickExtension(mime) {
    const m = String(mime || '').toLowerCase();
    if (m.includes('webm')) return '.webm';
    if (m.includes('mp4')) return '.mp4';
    if (m.includes('mpegurl') || m.includes('mpeg')) return '.mpeg';
    return '.bin';
}

function pickKind(mime) {
    const m = String(mime || '').toLowerCase();
    if (m.startsWith('audio/')) return 'audio';
    if (m.startsWith('video/')) return 'video';
    return 'unknown';
}

function getOrCreateCaptureStream(task, uid, mime) {
    let info = task._streams.get(uid);
    if (info) return info;
    const ext = pickExtension(mime);
    const file = path.join(task._dir, `${uid}${ext}`);
    const stream = fs.createWriteStream(file, { flags: 'w' });
    info = {
        uid,
        mime,
        kind: pickKind(mime),
        ext,
        file,
        stream,
        bytes: 0,
        chunks: 0,
        ended: false,
        streamError: null,
    };
    stream.on('error', (err) => {
        info.streamError = err.message;
        taskLog(task, `stream error uid=${uid}: ${err.message}`);
    });
    task._streams.set(uid, info);
    taskLog(task, `capture stream registered uid=${uid} mime=${mime} kind=${info.kind} file=${file}`);
    return info;
}

function handleCaptureChunk(event, uid, mime, data) {
    const task = captureSenders.get(event.sender.id);
    if (!task || task._settled) return;
    if (typeof uid !== 'string' || !UID_RE.test(uid)) {
        taskLog(task, `rejected invalid uid from wc=${event.sender.id}`);
        return;
    }
    let buf;
    try {
        if (Buffer.isBuffer(data)) buf = data;
        else if (ArrayBuffer.isView(data)) buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        else if (data instanceof ArrayBuffer) buf = Buffer.from(data);
        else if (Array.isArray(data)) buf = Buffer.from(data);
        else {
            taskLog(task, `rejected chunk of unsupported type from wc=${event.sender.id}: ${Object.prototype.toString.call(data)}`);
            return;
        }
    } catch (err) {
        taskLog(task, `chunk conversion failed: ${err.message}`);
        return;
    }
    if (!buf || buf.length === 0 || buf.length > 64 * 1024 * 1024) {
        taskLog(task, `rejected chunk with invalid size ${buf ? buf.length : 0}`);
        return;
    }
    const mimeSafe = typeof mime === 'string' ? mime.slice(0, 240) : '';
    const info = getOrCreateCaptureStream(task, uid, mimeSafe);
    if (info.streamError) return;
    info.bytes += buf.length;
    info.chunks += 1;
    task.downloadedBytes = (task.downloadedBytes || 0) + buf.length;
    task.totalBytes = task.downloadedBytes;
    task.chunks = (task.chunks || 0) + 1;
    task._lastChunkAt = Date.now();
    if (task._mediaEndedAt || task._streamEndHint) {
        // New media arrived after an ended/endOfStream hint (e.g. an ad finished or the page
        // auto-started the next clip). Cancel auto-finalization and continue capturing.
        clearCaptureAutoFinish(task);
        task._mediaEndedAt = 0;
        task._streamEndHint = false;
        task.note = captureWorkingNote(task);
        broadcastState();
    }
    try {
        info.stream.write(buf);
    } catch (err) {
        info.streamError = err.message;
        taskLog(task, `stream write failed uid=${uid}: ${err.message}`);
    }
    scheduleBroadcast();
}

function handleCaptureDiag(event, message) {
    const task = captureSenders.get(event.sender.id);
    if (!task) return;
    const text = String(message || '');
    taskLog(task, `[page] ${text.slice(0, 1000)}`);
    if (task._settled || task.status !== 'capturing' || !text.includes('__MDC_MEDIA_EVENT__')) return;
    if (text.includes(' ENDED ')) {
        task._mediaEndedAt = Date.now();
        const prefix = task._fallbackNotice ? task._fallbackNotice + ' ' : '';
        task.note = `${prefix}检测到视频播放结束：可立即点击“完成并合并”；若 10 秒内没有新分片，程序也会自动收尾并合并。`;
        scheduleCaptureAutoFinish(task);
        broadcastState();
    } else if (text.includes(' END_OF_STREAM')) {
        task._streamEndHint = true;
        if (!task._mediaEndedAt) {
            const prefix = task._fallbackNotice ? task._fallbackNotice + ' ' : '';
            task.note = `${prefix}播放器报告缓冲已完整写入（MSE endOfStream）：可以点击“完成并合并”或关闭捕获窗口。`;
            broadcastState();
        }
    } else if (text.includes(' AUTO_RESUME ')) {
        const prefix = task._fallbackNotice ? task._fallbackNotice + ' ' : '';
        task.note = `${prefix}检测到暂停：已自动静音续播以继续缓冲；关闭捕获窗口或点击“完成并合并”可停止。`;
        broadcastState();
    } else if (text.includes(' AUTO_RESUME_FAILED ')) {
        const prefix = task._fallbackNotice ? task._fallbackNotice + ' ' : '';
        task.note = `${prefix}暂停后自动续播失败（可能被页面策略拦截）：请手动继续播放或重新开始捕获。`;
        broadcastState();
    }
}

async function closeCaptureStreams(task) {
    // Give any in-flight async IPC messages a brief moment to arrive before ending streams.
    await sleep(120);
    const jobs = [];
    for (const info of task._streams.values()) {
        if (!info.stream || info.ended) continue;
        info.ended = true;
        jobs.push(new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                resolve();
            };
            try {
                info.stream.once('finish', finish);
                info.stream.once('close', finish);
                info.stream.once('error', finish);
                info.stream.end();
            } catch (_) {
                finish();
            }
            setTimeout(finish, 5000);
        }));
    }
    await Promise.all(jobs);
    taskLog(task, `all streams ended: ${[...task._streams.values()].map((i) => `${i.uid}:${i.bytes}:${i.streamError || 'ok'}`).join(', ')}`);
}

function runTool(exe, args, options = {}) {
    return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let child;
        try {
            child = spawn(exe, args, {
                windowsHide: true,
                cwd: options.cwd || ROOT_DIR,
                env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
            });
        } catch (err) {
            resolve({ code: -1, stdout: '', stderr: err.message, timedOut: false });
            return;
        }
        const timer = setTimeout(() => {
            timedOut = true;
            killProcessTree(child.pid);
        }, options.timeout || 30000);
        child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
        child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
        child.once('error', (err) => {
            clearTimeout(timer);
            resolve({ code: -1, stdout, stderr: `${stderr}\n${err.message}`, timedOut });
        });
        child.once('close', (code) => {
            clearTimeout(timer);
            resolve({ code, stdout, stderr, timedOut });
        });
    });
}

async function probeMedia(file) {
    if (!toolInfo.ffprobe.ok) {
        return { ok: false, streams: [], error: 'ffprobe 不可用', code: -1, stderr: '' };
    }
    const r = await runTool(TOOL_PATHS.ffprobe, [
        '-v', 'error', '-show_entries', 'stream=index,codec_type,codec_name', '-of', 'json', file,
    ], { timeout: 30000 });
    if (r.code !== 0) {
        return { ok: false, streams: [], error: (r.stderr || `ffprobe exit ${r.code}`).trim(), code: r.code, stderr: r.stderr };
    }
    try {
        const parsed = JSON.parse(r.stdout || '{}');
        const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
        if (!streams.length) {
            return { ok: false, streams: [], error: 'ffprobe 未发现媒体轨道', code: 0, stderr: r.stderr };
        }
        return { ok: true, streams, error: null, code: 0, stderr: r.stderr };
    } catch (err) {
        return { ok: false, streams: [], error: `ffprobe 输出解析失败: ${err.message}`, code: 0, stderr: r.stderr };
    }
}

function chooseContainer(analyzed, combinedInput, inputVideo, inputAudio) {
    const codecs = new Set();
    if (combinedInput) {
        combinedInput.codecs.forEach((c) => codecs.add(c));
    } else {
        if (inputVideo) inputVideo.codecs.forEach((c) => codecs.add(c));
        if (inputAudio) inputAudio.codecs.forEach((c) => codecs.add(c));
    }
    const mp4Video = new Set(['h264', 'hevc', 'av1', 'mpeg4']);
    const mp4Audio = new Set(['aac', 'mp3', 'alac', 'ac3', 'eac3']);
    const webmVideo = new Set(['vp8', 'vp9', 'av1']);
    const webmAudio = new Set(['opus', 'vorbis']);
    const list = [...codecs];
    const videos = list.filter((c) => mp4Video.has(c) || webmVideo.has(c));
    const audios = list.filter((c) => mp4Audio.has(c) || webmAudio.has(c));
    const other = list.filter((c) => !videos.includes(c) && !audios.includes(c));
    const videoCodecs = list.filter((c) => !audios.includes(c));
    const audioCodecs = list.filter((c) => audios.includes(c));
    const onlyAudio = !combinedInput && !inputVideo && !!inputAudio;

    const mp4Ok = other.length === 0 &&
        videoCodecs.every((c) => mp4Video.has(c)) &&
        audioCodecs.every((c) => mp4Audio.has(c));
    if (mp4Ok) return onlyAudio ? '.m4a' : '.mp4';

    const webmOk = other.length === 0 &&
        videoCodecs.every((c) => webmVideo.has(c)) &&
        audioCodecs.every((c) => webmAudio.has(c));
    if (webmOk && !onlyAudio) return '.webm';
    return '.mkv';
}

async function finalizeCapture(task) {
    const analyzed = [];
    for (const info of task._streams.values()) {
        if (!info.bytes || info.bytes <= 0 || !fs.existsSync(info.file)) continue;
        const probe = await probeMedia(info.file);
        const types = probe.streams.map((s) => s.codec_type);
        const codecs = probe.streams.map((s) => s.codec_name).filter(Boolean);
        taskLog(task, `probe uid=${info.uid} mime=${info.mime} bytes=${info.bytes} ok=${probe.ok} types=${types.join(',')} codecs=${codecs.join(',')} err=${probe.error || ''}`);
        analyzed.push({ ...info, probe, types, codecs });
    }
    if (!analyzed.length) {
        throw new Error('没有捕获到任何 MSE 数据。请确认页面正在通过 MediaSource 播放，并等待视频缓冲完成后再关闭窗口。');
    }

    const combined = analyzed.filter((a) => a.probe.ok && a.types.includes('video') && a.types.includes('audio'));
    const videoOnly = analyzed.filter((a) => a.probe.ok && a.types.includes('video') && !a.types.includes('audio'));
    const audioOnly = analyzed.filter((a) => a.probe.ok && a.types.includes('audio') && !a.types.includes('video'));
    const largest = (arr) => arr.slice().sort((a, b) => b.bytes - a.bytes)[0];

    let combinedInput = null;
    let inputVideo = null;
    let inputAudio = null;
    const notes = [];
    if (combined.length) {
        combinedInput = largest(combined);
        notes.push('单缓冲同时含音视频，已直接重封装');
        if (combined.length > 1) notes.push(`共 ${combined.length} 条合并轨，已选数据量最大的一条`);
    } else {
        inputVideo = largest(videoOnly) || null;
        inputAudio = largest(audioOnly) || null;
    }

    if (!combinedInput && !inputVideo && !inputAudio) {
        const firstErr = analyzed.map((a) => a.probe.error).filter(Boolean)[0];
        throw new Error(`捕获数据无法被 ffprobe 识别为可合并的音视频轨${firstErr ? '：' + firstErr : ''}。原始分片保留在：${task._dir}`);
    }
    if (!inputVideo && !inputAudio && combinedInput) {
        // no-op, kept for clarity
    }
    if ((videoOnly.length > (inputVideo ? 1 : 0)) || (audioOnly.length > (inputAudio ? 1 : 0))) {
        notes.push(`共 ${videoOnly.length} 条视频缓冲、${audioOnly.length} 条音频缓冲，已选数据量最大的音视频轨`);
    }

    const ext = chooseContainer(analyzed, combinedInput, inputVideo, inputAudio);
    const base = sanitizeFilename(task.title || new URL(task.url).hostname || 'capture', 'capture');
    let outExt = ext;
    let outPath = uniqueOutputPath(settings.downloadDir, base, outExt);
    fs.mkdirSync(settings.downloadDir, { recursive: true });

    const videoCodecs = combinedInput ? combinedInput.codecs : (inputVideo ? inputVideo.codecs : []);
    const buildFfmpegArgs = (target) => {
        const args = ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin'];
        const shouldTagHevc = target.endsWith('.mp4') && videoCodecs.includes('hevc');
        if (combinedInput) {
            args.push('-i', combinedInput.file, '-map', '0:v:0?', '-map', '0:a:0?', '-c', 'copy');
            if (shouldTagHevc) args.push('-tag:v', 'hvc1');
            if (target.endsWith('.mp4') || target.endsWith('.m4a')) args.push('-movflags', '+faststart');
        } else {
            if (inputVideo) args.push('-i', inputVideo.file);
            if (inputAudio) args.push('-i', inputAudio.file);
            if (inputVideo && inputAudio) {
                args.push('-map', '0:v:0', '-map', '1:a:0', '-c', 'copy');
            } else if (inputVideo) {
                args.push('-map', '0:v:0', '-c', 'copy');
            } else {
                args.push('-map', '0:a:0', '-c', 'copy');
            }
            if (shouldTagHevc) args.push('-tag:v', 'hvc1');
            if (target.endsWith('.mp4') || target.endsWith('.m4a')) args.push('-movflags', '+faststart');
        }
        args.push(target);
        return args;
    };

    let ffArgs = buildFfmpegArgs(outPath);
    taskLog(task, `ffmpeg ${ffArgs.join(' ')}`);
    let ff = await runTool(TOOL_PATHS.ffmpeg, ffArgs, { timeout: 15 * 60 * 1000 });
    if (ff.code !== 0 && outExt === '.mp4') {
        // Some codec combinations that look MP4-friendly may still be rejected; fall back to Matroska.
        taskLog(task, `mp4 mux failed, retrying mkv: ${cleanAnsi(ff.stderr).trim()}`);
        try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch (_) { /* ignore */ }
        outExt = '.mkv';
        outPath = uniqueOutputPath(settings.downloadDir, base, outExt);
        ffArgs = buildFfmpegArgs(outPath);
        taskLog(task, `ffmpeg(retry) ${ffArgs.join(' ')}`);
        ff = await runTool(TOOL_PATHS.ffmpeg, ffArgs, { timeout: 15 * 60 * 1000 });
    }
    if (ff.code !== 0) {
        const errMsg = cleanAnsi(ff.stderr || ff.stdout || `exit ${ff.code}`).trim().slice(-1200);
        throw new Error(`ffmpeg 合并失败：${errMsg}`);
    }

    const verify = await probeMedia(outPath);
    if (!verify.ok) {
        throw new Error(`合并后的文件校验失败：${verify.error || 'ffprobe 无法识别'}（输出：${outPath}）`);
    }
    const outTypes = verify.streams.map((s) => s.codec_type);
    const outCodecs = verify.streams.map((s) => s.codec_name).filter(Boolean);
    if (inputVideo && inputAudio) {
        if (!outTypes.includes('video') || !outTypes.includes('audio')) {
            throw new Error(`合并结果缺少音轨或视频轨（检测到：${outTypes.join(', ') || '无'}）`);
        }
        notes.push(`已自动合并视频(${inputVideo.codecs.join('/')}) + 音频(${inputAudio.codecs.join('/')})`);
    } else if (combinedInput) {
        notes.push(`输出轨道：${outCodecs.join(' + ')}`);
    } else if (inputVideo) {
        notes.push(`仅捕获到视频轨（${inputVideo.codecs.join('/')}），没有音频缓冲`);
    } else if (inputAudio) {
        notes.push(`仅捕获到音频轨（${inputAudio.codecs.join('/')}），没有视频缓冲`);
    }

    taskLog(task, `final output=${outPath} bytes=${fs.statSync(outPath).size} streams=${outTypes.join(',')} codecs=${outCodecs.join(',')}`);
    return { file: outPath, note: notes.join('；'), codecs: outCodecs };
}

async function handleCaptureWindowsClosed(task) {
    if (!task || task._closedHandledAsync) return;
    task._closedHandledAsync = true;
    clearCaptureAutoFinish(task);
    try {
        await closeCaptureStreams(task);
        if (task._cancelRequested) {
            settleTask(task, 'canceled', { note: '已取消网页捕获；原始分片保留在数据目录。' });
            return;
        }
        task.status = 'processing';
        task.note = '正在分析轨道并自动合并音视频…';
        broadcastState();
        const result = await finalizeCapture(task);
        const prefix = task._fallbackFrom === 'download' ? '已从 yt-dlp 自动回退网页捕获；' : '';
        settleTask(task, 'done', { files: [result.file], title: task.title, note: prefix + result.note });
    } catch (err) {
        taskLog(task, `finalizeCapture failed: ${err.stack || err}`);
        settleTask(task, 'error', { error: err.message });
    }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function validateUrl(raw) {
    if (typeof raw !== 'string') throw new Error('网址必须是字符串');
    const s = raw.trim();
    if (!s) throw new Error('请粘贴视频链接或分享文案');
    if (s.length > 16384) throw new Error('粘贴的内容过长');
    const normalized = normalizeInputToUrl(s);
    if (!normalized) {
        throw new Error('没有识别到网址。请粘贴完整视频链接，或包含 http/https 链接的平台分享文案。');
    }
    let u;
    try { u = new URL(normalized); } catch (_) { throw new Error('网址格式无效，请检查链接是否完整'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('仅支持 http / https 网址');
    return u;
}

function enqueueDownload(payload) {
    requireLegalAccepted();
    const u = validateUrl(payload && payload.url);
    const quality = Object.prototype.hasOwnProperty.call(QUALITY_FORMATS, payload.quality) ? payload.quality : settings.quality;
    const opts = payload.options && typeof payload.options === 'object' ? payload.options : {};
    if (typeof opts.playlist === 'boolean') settings.playlist = opts.playlist;
    if (typeof opts.subtitles === 'boolean') settings.subtitles = opts.subtitles;
    if (typeof opts.cookies === 'string' && COOKIE_SOURCES.has(opts.cookies)) settings.cookies = opts.cookies;
    if (typeof opts.keepBuffering === 'boolean') settings.keepBuffering = opts.keepBuffering;
    if (Object.prototype.hasOwnProperty.call(QUALITY_FORMATS, payload.quality)) settings.quality = payload.quality;
    saveSettings();
    const task = createTask({ type: 'download', url: u.href, quality, title: u.hostname || u.href });
    setImmediate(pumpQueue);
    return publicTask(task);
}

function enqueueCapture(payload) {
    requireLegalAccepted();
    const u = validateUrl(payload && payload.url);
    const opts = payload && payload.options && typeof payload.options === 'object' ? payload.options : {};
    const taskOpts = {};
    if (typeof opts.keepBuffering === 'boolean') {
        settings.keepBuffering = opts.keepBuffering;
        taskOpts.keepBuffering = opts.keepBuffering;
        saveSettings();
    }
    const task = createTask({ type: 'capture', url: u.href, quality: null, title: u.hostname || u.href });
    task._keepBuffering = typeof taskOpts.keepBuffering === 'boolean' ? taskOpts.keepBuffering : settings.keepBuffering !== false;
    setImmediate(pumpQueue);
    return publicTask(task);
}

async function cancelTask(task) {
    if (task._settled) return publicTask(task);
    task._cancelRequested = true;
    if (task.status === 'queued') {
        settleTask(task, 'canceled', { note: '已取消（尚未开始）' });
        return publicTask(task);
    }
    if (task.type === 'download') {
        if (task._proc && task._proc.pid) killProcessTree(task._proc.pid);
        return publicTask(task);
    }
    if (task.type === 'capture') {
        clearCaptureAutoFinish(task);
        for (const win of [...task._windows]) {
            try { win.close(); } catch (_) { /* ignore */ }
        }
        return publicTask(task);
    }
    return publicTask(task);
}

function registerIpc() {
    ipcMain.on('capture:get-inject', (event) => {
        event.returnValue = injectSource;
    });
    ipcMain.on('capture:get-auto-resume', (event) => {
        const task = captureSenders.get(event.sender.id);
        event.returnValue = !!(task && task._keepBuffering !== false);
    });
    ipcMain.on('capture:chunk', handleCaptureChunk);
    ipcMain.on('capture:diag', handleCaptureDiag);

    ipcMain.handle('app:get-state', () => buildState());

    ipcMain.handle('legal:get', () => legalState());
    ipcMain.handle('legal:accept', (_event, payload) => {
        if (!payload || payload.agreed !== true) return { ok: false, error: '请先勾选已阅读并同意' };
        legalRecord = {
            accepted: true,
            version: DISCLAIMER_VERSION,
            hash: DISCLAIMER_HASH,
            acceptedAt: new Date().toISOString(),
            appVersion: app.getVersion(),
        };
        writeJsonAtomic(LEGAL_FILE, legalRecord);
        logLine(`disclaimer accepted version=${DISCLAIMER_VERSION}`);
        broadcastState();
        return { ok: true, acceptedAt: legalRecord.acceptedAt };
    });
    ipcMain.handle('legal:decline', () => {
        logLine('disclaimer declined, exiting');
        setImmediate(() => app.quit());
        return { ok: true };
    });
    ipcMain.handle('automation:open-window', () => {
        requireLegalAccepted();
        openAutomationWindow();
        return { ok: true };
    });
    ipcMain.handle('help:open-window', () => {
        openHelpWindow();
        return { ok: true };
    });

    ipcMain.handle('tasks:add-download', (_event, payload) => {
        try {
            return { ok: true, task: enqueueDownload(payload || {}) };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    });

    ipcMain.handle('tasks:add-capture', (_event, payload) => {
        try {
            return { ok: true, task: enqueueCapture(payload || {}) };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    });

    ipcMain.handle('tasks:cancel', async (_event, id) => {
        const task = taskById.get(String(id));
        if (!task) return { ok: false, error: '任务不存在' };
        await cancelTask(task);
        return { ok: true };
    });

    ipcMain.handle('tasks:finish-capture', (_event, id) => {
        const task = taskById.get(String(id));
        if (!task) return { ok: false, error: '任务不存在' };
        if (task.type !== 'capture' || task.status !== 'capturing') {
            return { ok: false, error: '该任务当前不在捕获阶段' };
        }
        const ok = finishCaptureTask(task, 'manual-button');
        return ok ? { ok: true } : { ok: false, error: '无法结束捕获' };
    });

    ipcMain.handle('tasks:remove', (_event, id) => {
        const task = taskById.get(String(id));
        if (!task) return { ok: true };
        if (activeTask === task || (!task._settled && !isSettled(task.status))) {
            return { ok: false, error: '活动中的任务请先取消' };
        }
        tasks = tasks.filter((t) => t !== task);
        taskById.delete(task.id);
        scheduleHistorySave();
        broadcastState();
        return { ok: true };
    });

    ipcMain.handle('tasks:clear-finished', () => {
        tasks = tasks.filter((t) => !t._settled && !isSettled(t.status));
        for (const key of [...taskById.keys()]) {
            if (!tasks.some((t) => t.id === key)) taskById.delete(key);
        }
        scheduleHistorySave();
        broadcastState();
        return { ok: true };
    });

    ipcMain.handle('settings:update', (_event, patch) => {
        try {
            if (!patch || typeof patch !== 'object') return { ok: false, error: '无效设置' };
            const next = { ...settings };
            if (typeof patch.downloadDir === 'string' && patch.downloadDir.trim()) {
                const dir = path.resolve(patch.downloadDir.trim());
                fs.mkdirSync(dir, { recursive: true });
                next.downloadDir = dir;
            }
            if (Object.prototype.hasOwnProperty.call(QUALITY_FORMATS, patch.quality)) next.quality = patch.quality;
            if (typeof patch.playlist === 'boolean') next.playlist = patch.playlist;
            if (typeof patch.subtitles === 'boolean') next.subtitles = patch.subtitles;
            if (typeof patch.cookies === 'string' && COOKIE_SOURCES.has(patch.cookies)) next.cookies = patch.cookies;
            if (typeof patch.keepBuffering === 'boolean') next.keepBuffering = patch.keepBuffering;
            settings = normalizeSettings(next);
            saveSettings();
            broadcastState();
            return { ok: true };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    });

    ipcMain.handle('dialog:choose-directory', async () => {
        const r = await dialog.showOpenDialog(mainWindow, {
            title: '选择下载保存目录',
            defaultPath: settings.downloadDir,
            properties: ['openDirectory', 'createDirectory'],
        });
        if (r.canceled || !r.filePaths.length) return null;
        return r.filePaths[0];
    });

    ipcMain.handle('shell:open-file', async (_event, taskId) => {
        const task = taskById.get(String(taskId));
        if (!task) return { ok: false, error: '任务不存在' };
        if ((!task.file || !fs.existsSync(task.file)) && repairTaskFile(task)) {
            scheduleHistorySave();
            broadcastState();
        }
        if (!task.file || !fs.existsSync(task.file)) return { ok: false, error: '文件已被移动或删除' };
        const err = await shell.openPath(task.file);
        return err ? { ok: false, error: err } : { ok: true };
    });

    ipcMain.handle('shell:show-task-file', (_event, taskId) => {
        const task = taskById.get(String(taskId));
        if (!task) return { ok: false, error: '任务不存在' };
        if ((!task.file || !fs.existsSync(task.file)) && repairTaskFile(task)) {
            scheduleHistorySave();
            broadcastState();
        }
        if (!task.file || !fs.existsSync(task.file)) return { ok: false, error: '文件不存在' };
        shell.showItemInFolder(task.file);
        return { ok: true };
    });

    ipcMain.handle('shell:open-download-dir', async () => {
        try { fs.mkdirSync(settings.downloadDir, { recursive: true }); } catch (_) { /* ignore */ }
        const err = await shell.openPath(settings.downloadDir);
        return err ? { ok: false, error: err } : { ok: true };
    });

    ipcMain.handle('shell:open-task-raw-dir', (_event, taskId) => {
        const task = taskById.get(String(taskId));
        if (!task || !task._dir || !fs.existsSync(task._dir)) return { ok: false, error: '原始分片目录不存在' };
        shell.openPath(task._dir);
        return { ok: true };
    });

    ipcMain.handle('app:get-task-log', (_event, taskId) => {
        const task = taskById.get(String(taskId));
        if (!task) return '';
        const file = path.join(LOG_DIR, `task-${task.id}.log`);
        try {
            const text = fs.readFileSync(file, 'utf8');
            return text.slice(-12000);
        } catch (_) {
            return '';
        }
    });
}

// ---------------------------------------------------------------------------
// Windows / lifecycle
// ---------------------------------------------------------------------------

function createMainWindow() {
    mainWindow = new BrowserWindow({
        width: 1260,
        height: 860,
        minWidth: 920,
        minHeight: 640,
        show: !TEST_MODE,
        title: 'download-web-videos',
        backgroundColor: '#0b1020',
        icon: APP_ICON,
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, 'ui-preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            spellcheck: false,
        },
    });
    mainWindow.setMenuBarVisibility(false);
    mainWindow.on('closed', () => {
        mainWindow = null;
        maybeQuitIfIdle();
    });
    mainWindow.webContents.on('did-finish-load', () => {
        broadcastState();
    });
    mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function openAutomationWindow() {
    if (automationWindow && !automationWindow.isDestroyed()) {
        if (automationWindow.isMinimized()) automationWindow.restore();
        automationWindow.show();
        automationWindow.focus();
        return;
    }
    automationWindow = new BrowserWindow({
        width: 1180,
        height: 840,
        minWidth: 900,
        minHeight: 620,
        title: '自动化工作台 - download-web-videos',
        backgroundColor: '#0b1020',
        icon: APP_ICON,
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, 'automation-preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            spellcheck: false,
        },
    });
    automationWindow.setMenuBarVisibility(false);
    automationWindow.on('closed', () => { automationWindow = null; });
    automationWindow.loadFile(path.join(__dirname, 'renderer', 'automation.html'));
}

function openHelpWindow() {
    if (helpWindow && !helpWindow.isDestroyed()) {
        if (helpWindow.isMinimized()) helpWindow.restore();
        helpWindow.show();
        helpWindow.focus();
        return;
    }
    helpWindow = new BrowserWindow({
        width: 1120,
        height: 840,
        minWidth: 860,
        minHeight: 600,
        title: '使用说明书、注意事项与常见问题 - download-web-videos',
        backgroundColor: '#07111f',
        icon: APP_ICON,
        autoHideMenuBar: true,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            spellcheck: false,
        },
    });
    helpWindow.setMenuBarVisibility(false);
    helpWindow.on('closed', () => { helpWindow = null; });
    helpWindow.loadFile(path.join(__dirname, 'renderer', 'help.html'));
}

function installUaOverride() {
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
    session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
        details.requestHeaders['User-Agent'] = UA;
        callback({ requestHeaders: details.requestHeaders });
    });
}

function installCustomSchemeBlockers() {
    // Douyin/TikTok pages sometimes try to hand custom-scheme links to Windows.
    // Without a registered handler the OS shows "获取打开此 'bytedance' 链接的应用".
    // Keep these navigations inside Electron and answer with an empty response.
    for (const scheme of ['bytedance', 'douyin', 'aweme', 'snssdk1128', 'snssdk1233']) {
        try {
            protocol.handle(scheme, () => new Response('', { status: 204 }));
            logLine(`custom scheme blocked internally: ${scheme}://`);
        } catch (err) {
            logLine(`custom scheme handler failed ${scheme}: ${err.message}`);
        }
    }
}

function runStartupSelfTest() {
    // Only used by automated local smoke tests. Production launches never set MDC_TEST_MODE.
    const target = process.env.MDC_TEST_URL;
    if (!target) return;
    const kind = process.env.MDC_TEST_KIND || 'download';
    const quality = process.env.MDC_TEST_QUALITY || 'best';
    let selfTestTaskId = null;
    setTimeout(() => {
        try {
            const created = kind === 'capture'
                ? enqueueCapture({ url: target })
                : enqueueDownload({ url: target, quality });
            selfTestTaskId = created.id;
        } catch (err) {
            logLine(`selftest enqueue failed: ${err.message}`);
            app.exit(2);
        }
    }, 500);

    const holdMs = Number(process.env.MDC_TEST_HOLD_MS || '8000');
    setTimeout(() => {
        if (activeTask && activeTask.type === 'capture' && activeTask._windows) {
            for (const win of [...activeTask._windows]) {
                try { win.close(); } catch (_) { /* ignore */ }
            }
        }
    }, holdMs);

    const poll = setInterval(() => {
        const settled = selfTestTaskId ? taskById.get(selfTestTaskId) : null;
        if (!settled || !isSettled(settled.status)) return;
        clearInterval(poll);
        logLine(`SELFTEST_RESULT ${JSON.stringify(publicTask(settled))}`);
        const code = settled.status === 'done' ? 0 : 3;
        setTimeout(() => {
            quitting = true;
            app.exit(code);
        }, 300);
    }, 200);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
        }
    });

    app.whenReady().then(() => {
        logLine(`=== download-web-videos ${app.getVersion()} starting ===`);
        loadSettings();
        loadLegal();
        loadHistory();
        detectTools();
        try {
            injectSource = fs.readFileSync(INJECT_PATH, 'utf8');
        } catch (err) {
            logLine(`cannot read inject source: ${err.message}`);
            injectSource = '';
        }
        Menu.setApplicationMenu(null);
        installCustomSchemeBlockers();
        installUaOverride();
        registerIpc();
        registerAutomation({ ipcMain, shell, appHome: APP_HOME, ensureAllowed: requireLegalAccepted });
        createMainWindow();
        runStartupSelfTest();
        setImmediate(pumpQueue);
    });
}

app.on('before-quit', () => {
    quitting = true;
    if (activeTask && activeTask.type === 'download' && activeTask._proc && activeTask._proc.pid) {
        killProcessTree(activeTask._proc.pid);
    }
    if (historySaveTimer) {
        clearTimeout(historySaveTimer);
        historySaveTimer = null;
        saveHistoryNow();
    }
});

app.on('window-all-closed', () => {
    if (process.platform === 'darwin') return;
    if (activeTask || tasks.some((t) => t.status === 'queued' && !t._settled)) {
        quitWhenIdle = true; // finish queued work without a window, then exit
        return;
    }
    app.quit();
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
});
