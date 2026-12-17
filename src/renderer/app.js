'use strict';

(() => {
    const api = window.mdc;
    const URL_UTILS = window.MDCUrlUtils;
    const $ = (id) => document.getElementById(id);

    if (!api) {
        document.body.innerHTML = '<div style="padding:40px;color:#fff;font-family:Segoe UI">界面桥接初始化失败，请重新启动程序。</div>';
        return;
    }

    let state = { tasks: [], settings: {}, tools: {}, appVersion: '' };
    let toastTimer = null;
    let submitting = false;
    let legalReadOnly = false;
    let legalInfo = null;
    const knownTaskIds = new Set();

    const STATUS_LABEL = {
        queued: '等待中',
        downloading: '下载中',
        capturing: '捕获中',
        processing: '合并中',
        done: '已完成',
        error: '失败',
        canceled: '已取消',
    };

    const QUALITY_LABEL = {
        best: '最佳画质',
        '2160': '4K',
        '1080': '1080p',
        '720': '720p',
        '480': '480p',
        '360': '360p',
        audio: '仅音频 MP3',
    };

    const TOOL_LABEL = { ytDlp: 'yt-dlp', ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };

    const ICON_DOWNLOAD = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"></path><path d="m7 10 5 5 5-5"></path><path d="M4 19h16"></path></svg>';
    const ICON_CAPTURE = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"></rect><path d="M8 21h8"></path><path d="M12 17v4"></path><path d="m10 9 4 2.5-4 2.5z"></path></svg>';

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[ch]));
    }

    function formatBytes(n) {
        const value = Number(n);
        if (!Number.isFinite(value) || value <= 0) return '0 B';
        const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
        let v = value;
        let i = 0;
        while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
        return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
    }

    function basename(p) {
        const parts = String(p || '').split(/[\\/]/);
        return parts[parts.length - 1] || p || '';
    }

    function clipMiddle(value, maxLength = 84) {
        const s = String(value || '');
        if (s.length <= maxLength) return s;
        const head = Math.ceil((maxLength - 1) * 0.55);
        const tail = (maxLength - 1) - head;
        return `${s.slice(0, head)}…${s.slice(-tail)}`;
    }

    function toast(message, type = 'info') {
        const el = $('toast');
        el.textContent = message;
        el.className = `toast show ${type === 'error' ? 'error' : (type === 'success' ? 'success' : '')}`;
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { el.className = 'toast'; }, type === 'error' ? 4600 : 2800);
    }

    function normalizeUrl(raw) {
        if (!URL_UTILS) return String(raw || '').trim();
        return URL_UTILS.normalizeInputToUrl(raw);
    }

    function isSettled(status) {
        return status === 'done' || status === 'error' || status === 'canceled';
    }

    function shortVersion(key, version) {
        let v = String(version || '').trim();
        if (!v) return '';
        if (key === 'ffmpeg' || key === 'ffprobe') {
            const m = v.match(/version\s+([^\s]+)/i);
            if (m) v = m[1];
            if (v.includes('-full_build')) v = `${v.split('-full_build')[0]} full`;
        }
        return v.length > 30 ? `${v.slice(0, 29)}…` : v;
    }

    function renderTools(tools) {
        const box = $('toolChips');
        box.innerHTML = ['ytDlp', 'ffmpeg', 'ffprobe'].map((key) => {
            const info = (tools && tools[key]) || { ok: false, version: '未检测', path: '' };
            const title = `${TOOL_LABEL[key]} ${info.version || ''}\n${info.path || ''}`;
            return `<span class="tool-chip ${info.ok ? 'ok' : 'bad'}" title="${escapeHtml(title)}"><span class="dot"></span><span class="tool-name">${TOOL_LABEL[key]}</span><span>${escapeHtml(shortVersion(key, info.version || '缺失'))}</span></span>`;
        }).join('');
    }

    function renderStats(tasks) {
        const total = tasks.length;
        const active = tasks.filter((t) => !isSettled(t.status)).length;
        const done = tasks.filter((t) => t.status === 'done').length;
        const failed = tasks.filter((t) => t.status === 'error' || t.status === 'canceled').length;
        $('statTotal').textContent = String(total);
        $('statActive').textContent = String(active);
        $('statDone').textContent = String(done);
        $('statFailed').textContent = String(failed);
        const current = tasks.find((t) => t.status === 'downloading' || t.status === 'capturing' || t.status === 'processing');
        if (current) {
            $('queueHint').textContent = `当前：${STATUS_LABEL[current.status]} · ${current.title}`;
        } else if (active > 0) {
            $('queueHint').textContent = `串行执行 · ${active} 个任务排队中`;
        } else {
            $('queueHint').textContent = '串行执行 · 一次一个任务';
        }
    }

    function metaItem(label, value, mono = false) {
        return `<span class="meta-item"><span class="k">${escapeHtml(label)}</span><strong class="${mono ? 'mono' : ''}">${escapeHtml(value)}</strong></span>`;
    }

    function renderTask(task) {
        const id = escapeHtml(task.id);
        const status = task.status;
        const statusLabel = status === 'capturing' && task.mediaEnded ? '可合并' : (STATUS_LABEL[status] || status);
        const isDownload = task.type === 'download';
        const active = status === 'downloading' || status === 'capturing' || status === 'processing';
        const isNew = !knownTaskIds.has(task.id);
        knownTaskIds.add(task.id);

        const progress = task.progress == null ? null : Number(task.progress);
        const indeterminate = active && (status === 'capturing' || status === 'processing' || progress == null || !Number.isFinite(progress));
        let barWidth = 0;
        if (status === 'done') barWidth = 100;
        else if (Number.isFinite(progress)) barWidth = Math.max(0, Math.min(100, progress));

        let progressText = '';
        if (status === 'done') progressText = '100%';
        else if (status === 'downloading') progressText = Number.isFinite(progress) ? `${progress.toFixed(1)}%` : '连接中';
        else if (status === 'capturing') progressText = task.mediaEnded ? '可合并' : '捕获中';
        else if (status === 'processing') progressText = '合并中';
        else if (status === 'queued') progressText = '排队';
        else if (status === 'error') progressText = '失败';
        else progressText = '已取消';

        const engineBadge = isDownload
            ? '<span class="badge badge-engine">yt-dlp 网络引擎</span>'
            : '<span class="badge badge-engine capture">MSE 网页捕获</span>';
        const fallbackBadge = !isDownload && task.fallbackFrom === 'download'
            ? '<span class="badge badge-attempt">已先尝试 yt-dlp 直取</span>'
            : '';
        const qualityBadge = isDownload && QUALITY_LABEL[task.quality]
            ? `<span class="badge badge-quality">${escapeHtml(QUALITY_LABEL[task.quality])}</span>`
            : (!isDownload ? '<span class="badge badge-quality">自动合并</span>' : '');
        const icon = isDownload ? ICON_DOWNLOAD : ICON_CAPTURE;

        const meta = [];
        if (status === 'downloading') {
            if (task.speed) meta.push(metaItem('速度', task.speed, true));
            if (task.eta) meta.push(metaItem('剩余', task.eta, true));
            if (task.downloadedBytes) {
                const totalPart = task.totalBytes > 0 ? ` / ${formatBytes(task.totalBytes)}` : '';
                meta.push(metaItem('已下载', `${formatBytes(task.downloadedBytes)}${totalPart}`, true));
            }
        } else if (status === 'capturing') {
            meta.push(metaItem('已缓存', formatBytes(task.downloadedBytes || 0), true));
            meta.push(metaItem('分片', String(task.chunks || 0), true));
            meta.push(`<span class="meta-note">${escapeHtml(task.note || '等待缓冲完成后关闭捕获窗口，程序会自动分析并合并音视频')}</span>`);
        } else if (status === 'processing') {
            meta.push('<span class="meta-note">正在用 ffprobe 识别轨道并用 ffmpeg 自动合并，请稍候…</span>');
        } else if (status === 'done') {
            if (task.files && task.files.length > 1) meta.push(metaItem('文件', `${task.files.length} 个`, true));
            else if (task.file) {
                const fullName = basename(task.file);
                meta.push(`<span class="meta-item" title="${escapeHtml(fullName)}"><span class="k">文件</span><strong class="mono">${escapeHtml(clipMiddle(fullName))}</strong></span>`);
            }
            if (!isDownload && task.downloadedBytes) meta.push(metaItem('捕获量', formatBytes(task.downloadedBytes), true));
            if (task.note) meta.push(`<span class="meta-note">${escapeHtml(task.note)}</span>`);
        } else if (status === 'queued') {
            meta.push('<span class="meta-note">等待前一个任务完成</span>');
        } else if (status === 'canceled') {
            if (task.note) meta.push(`<span class="meta-note">${escapeHtml(task.note)}</span>`);
        }

        let errorBlock = '';
        if (status === 'error' && task.error) {
            errorBlock = `<div class="task-error">${escapeHtml(task.error)}</div>`;
        }
        let detailsBlock = '';
        if (status === 'error' && Array.isArray(task.errorDetails) && task.errorDetails.length) {
            const detailText = task.errorDetails.join('\n');
            if (detailText && detailText !== task.error) {
                detailsBlock = `<details class="task-details"><summary>查看 yt-dlp 错误日志</summary><pre>${escapeHtml(detailText)}</pre></details>`;
            }
        }

        const buttons = [];
        if (status === 'capturing') {
            buttons.push(`<button class="btn btn-success-ghost" data-action="finishCapture" data-id="${id}">完成并合并</button>`);
        }
        if (status === 'queued' || status === 'downloading' || status === 'capturing') {
            buttons.push(`<button class="btn btn-danger-ghost" data-action="cancel" data-id="${id}">${task.type === 'capture' ? '取消捕获' : '取消下载'}</button>`);
        }
        if (status === 'done' && task.file) {
            buttons.push(`<button class="btn btn-success-ghost" data-action="open" data-id="${id}">打开文件</button>`);
            buttons.push(`<button class="btn btn-ghost" data-action="reveal" data-id="${id}">所在文件夹</button>`);
        }
        if (!isDownload && (status === 'done' || status === 'error')) {
            buttons.push(`<button class="btn btn-ghost" data-action="raw" data-id="${id}">原始分片</button>`);
        }
        if (status === 'error' || status === 'canceled') {
            buttons.push(`<button class="btn btn-ghost" data-action="retry" data-id="${id}">重试</button>`);
            if (isDownload) {
                buttons.push(`<button class="btn btn-secondary" data-action="capture" data-id="${id}">改用网页捕获</button>`);
            }
        }
        if (isSettled(status)) {
            buttons.push(`<button class="btn btn-danger-ghost" data-action="remove" data-id="${id}">删除记录</button>`);
        }

        return `
            <article class="task-card status-${escapeHtml(status)}${isNew ? ' is-new' : ''}">
                <div class="task-top">
                    <div class="task-icon type-${isDownload ? 'download' : 'capture'} status-${escapeHtml(status)}">${icon}</div>
                    <div class="task-main">
                        <div class="task-title-row">
                            <h3 class="task-title">${escapeHtml(task.title || '媒体任务')}</h3>
                            ${fallbackBadge}${engineBadge}${qualityBadge}
                        </div>
                        <div class="task-url" title="${escapeHtml(task.url)}">${escapeHtml(task.url)}</div>
                    </div>
                    <span class="status-badge ${escapeHtml(status)}">${escapeHtml(statusLabel)}</span>
                </div>
                <div class="task-progress-wrap">
                    <div class="progress-track${indeterminate ? ' indeterminate' : ''} ${escapeHtml(status)}">
                        <div class="progress-bar" style="width:${barWidth}%"></div>
                    </div>
                    <span class="progress-value">${escapeHtml(progressText)}</span>
                </div>
                ${meta.length ? `<div class="task-meta">${meta.join('')}</div>` : ''}
                ${errorBlock}${detailsBlock}
                ${buttons.length ? `<div class="task-actions">${buttons.join('')}</div>` : ''}
            </article>`;
    }

    function render(nextState) {
        state = nextState || state;
        const tasks = Array.isArray(state.tasks) ? state.tasks : [];
        const settings = state.settings || {};
        $('appVersion').textContent = `v${state.appVersion || '0.5.1'}`;
        renderTools(state.tools || {});
        renderStats(tasks);

        $('dirPath').textContent = settings.downloadDir || '—';
        $('dirPath').title = settings.downloadDir || '';
        if (document.activeElement !== $('qualitySelect') && settings.quality) $('qualitySelect').value = settings.quality;
        if (typeof settings.playlist === 'boolean') $('playlistChk').checked = settings.playlist;
        if (typeof settings.subtitles === 'boolean') $('subtitlesChk').checked = settings.subtitles;
        if (typeof settings.keepBuffering === 'boolean') $('keepBufferingChk').checked = settings.keepBuffering;
        if (settings.cookies) $('cookiesSelect').value = settings.cookies;

        const list = $('taskList');
        if (!tasks.length) {
            list.innerHTML = '';
            $('emptyState').style.display = '';
        } else {
            $('emptyState').style.display = 'none';
            list.innerHTML = tasks.slice().reverse().map(renderTask).join('');
        }
        $('btnClearFinished').disabled = !tasks.some((t) => isSettled(t.status));
    }

    async function submit(kind) {
        if (submitting) return;
        const raw = $('urlInput').value.trim();
        if (!raw) {
            toast('请先粘贴视频链接', 'error');
            $('urlInput').focus();
            return;
        }
        const url = normalizeUrl(raw);
        if (!url) {
            toast('没有识别到网址。请粘贴完整视频链接，或包含 http/https 链接的分享文案。', 'error');
            $('urlInput').focus();
            return;
        }
        submitting = true;
        $('btnDownload').disabled = true;
        $('btnCapture').disabled = true;
        try {
            if (kind === 'capture') {
                const result = await api.addCapture({ url, options: { keepBuffering: $('keepBufferingChk').checked } });
                if (result && result.ok) {
                    $('urlInput').value = '';
                    toast('已加入队列，轮到它时会自动打开捕获窗口', 'success');
                } else {
                    toast((result && result.error) || '添加捕获任务失败', 'error');
                }
            } else {
                const result = await api.addDownload({
                    url,
                    quality: $('qualitySelect').value,
                    options: {
                        playlist: $('playlistChk').checked,
                        subtitles: $('subtitlesChk').checked,
                        cookies: $('cookiesSelect').value,
                        keepBuffering: $('keepBufferingChk').checked,
                    },
                });
                if (result && result.ok) {
                    $('urlInput').value = '';
                    if (state.tools && state.tools.ytDlp && !state.tools.ytDlp.ok) {
                        toast('已加入队列，但 yt-dlp 未就绪，任务运行时可能失败', 'error');
                    } else {
                        toast('已加入下载队列', 'success');
                    }
                } else {
                    toast((result && result.error) || '添加下载任务失败', 'error');
                }
            }
            $('urlInput').focus();
        } catch (err) {
            toast(`操作失败：${err && err.message ? err.message : err}`, 'error');
        } finally {
            submitting = false;
            $('btnDownload').disabled = false;
            $('btnCapture').disabled = false;
        }
    }

    async function persistSetting(patch) {
        try {
            const r = await api.updateSettings(patch);
            if (!r || !r.ok) toast((r && r.error) || '保存设置失败', 'error');
        } catch (err) {
            toast(`保存设置失败：${err.message}`, 'error');
        }
    }

    function displayLegal(info, readOnly) {
        legalInfo = info;
        legalReadOnly = readOnly;
        $('legalKicker').textContent = readOnly ? '使用须知' : '首次使用确认';
        $('legalTitle').textContent = info.title;
        $('legalMeta').textContent = `版本 ${info.version} · 生效日期 ${info.effectiveDate}${info.acceptedAt ? ` · 已同意于 ${String(info.acceptedAt).replace('T', ' ').slice(0, 19)}` : ''}`;
        const body = $('legalBody');
        body.innerHTML = '';
        for (const paragraph of info.paragraphs) {
            const p = document.createElement('p');
            p.textContent = paragraph;
            body.appendChild(p);
        }
        body.scrollTop = 0;
        $('legalAgree').checked = false;
        $('legalCheckWrap').classList.toggle('hidden', readOnly);
        $('btnLegalDecline').style.display = readOnly ? 'none' : '';
        $('btnLegalAccept').textContent = readOnly ? '关闭' : '同意并继续';
        $('btnLegalAccept').disabled = !readOnly;
        $('legalModal').classList.remove('hidden');
        setTimeout(() => { try { body.focus(); } catch (_) { /* ignore */ } }, 60);
    }

    async function showLegal(readOnly) {
        try {
            const info = await api.getLegal();
            displayLegal(info, readOnly || info.accepted);
        } catch (err) {
            toast(`读取免责声明失败：${err.message}`, 'error');
        }
    }

    async function initLegal() {
        try {
            const info = await api.getLegal();
            if (!info.accepted) displayLegal(info, false);
        } catch (err) {
            toast(`读取免责声明失败：${err.message}`, 'error');
        }
    }

    function bindEvents() {
        $('btnDownload').addEventListener('click', () => submit('download'));
        $('btnCapture').addEventListener('click', () => submit('capture'));
        $('urlInput').addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                submit('download');
            }
        });
        $('urlInput').addEventListener('input', () => {
            const raw = $('urlInput').value;
            if (!raw || !/\s/.test(raw.trim())) return;
            const extracted = normalizeUrl(raw);
            if (extracted && extracted !== raw.trim()) {
                $('urlInput').value = extracted;
                toast('已自动从分享文案中提取链接', 'success');
            }
        });
        $('qualitySelect').addEventListener('change', () => persistSetting({ quality: $('qualitySelect').value }));
        $('playlistChk').addEventListener('change', () => persistSetting({ playlist: $('playlistChk').checked }));
        $('subtitlesChk').addEventListener('change', () => persistSetting({ subtitles: $('subtitlesChk').checked }));
        $('keepBufferingChk').addEventListener('change', () => persistSetting({ keepBuffering: $('keepBufferingChk').checked }));
        $('cookiesSelect').addEventListener('change', () => persistSetting({ cookies: $('cookiesSelect').value }));
        $('btnAutomation').addEventListener('click', async () => {
            try {
                const r = await api.openAutomation();
                if (!r || !r.ok) toast((r && r.error) || '打开自动化工作台失败', 'error');
            } catch (err) { toast(`打开自动化工作台失败：${err.message}`, 'error'); }
        });
        $('btnHelp').addEventListener('click', async () => {
            try {
                const r = await api.openHelp();
                if (!r || !r.ok) toast((r && r.error) || '打开使用手册失败', 'error');
            } catch (err) { toast(`打开使用手册失败：${err.message}`, 'error'); }
        });
        $('btnShowLegal').addEventListener('click', () => showLegal(true));
        $('legalAgree').addEventListener('change', () => {
            if (!legalReadOnly) $('btnLegalAccept').disabled = !$('legalAgree').checked;
        });
        $('btnLegalAccept').addEventListener('click', async () => {
            if (legalReadOnly) {
                $('legalModal').classList.add('hidden');
                return;
            }
            if (!$('legalAgree').checked || !legalInfo) return;
            $('btnLegalAccept').disabled = true;
            try {
                const r = await api.acceptLegal({ agreed: true, version: legalInfo.version });
                if (r && r.ok) {
                    legalReadOnly = true;
                    $('legalModal').classList.add('hidden');
                    toast('已同意使用须知，欢迎使用 download-web-videos', 'success');
                } else {
                    toast((r && r.error) || '保存确认失败', 'error');
                    $('btnLegalAccept').disabled = false;
                }
            } catch (err) {
                toast(`保存确认失败：${err.message}`, 'error');
                $('btnLegalAccept').disabled = false;
            }
        });
        $('btnLegalDecline').addEventListener('click', async () => {
            try { await api.declineLegal(); } catch (_) { /* app is exiting */ }
        });

        $('btnChooseDir').addEventListener('click', async () => {
            try {
                const dir = await api.chooseDirectory();
                if (dir) {
                    await persistSetting({ downloadDir: dir });
                    toast('保存目录已更新', 'success');
                }
            } catch (err) {
                toast(`选择目录失败：${err.message}`, 'error');
            }
        });
        $('btnOpenDir').addEventListener('click', async () => {
            const r = await api.openDownloadDir();
            if (!r || !r.ok) toast((r && r.error) || '打开目录失败', 'error');
        });
        $('btnClearFinished').addEventListener('click', async () => {
            const r = await api.clearFinished();
            if (!r || !r.ok) toast((r && r.error) || '清除失败', 'error');
            else toast('已清除已结束的任务记录', 'success');
        });

        $('taskList').addEventListener('click', async (event) => {
            const btn = event.target.closest('button[data-action]');
            if (!btn) return;
            const id = btn.dataset.id;
            const action = btn.dataset.action;
            const task = state.tasks.find((t) => t.id === id);
            if (!task) return;
            btn.disabled = true;
            try {
                if (action === 'cancel') {
                    const r = await api.cancelTask(id);
                    if (!r || !r.ok) toast((r && r.error) || '取消失败', 'error');
                    else toast(task.type === 'capture' ? '正在关闭捕获窗口并取消…' : '已请求取消', 'success');
                } else if (action === 'finishCapture') {
                    const r = await api.finishCaptureTask(id);
                    if (!r || !r.ok) toast((r && r.error) || '结束捕获失败', 'error');
                    else toast('正在结束捕获并合并音视频…', 'success');
                } else if (action === 'open') {
                    const r = await api.openFile(id);
                    if (!r || !r.ok) toast((r && r.error) || '打开文件失败', 'error');
                } else if (action === 'reveal') {
                    const r = await api.showTaskFile(id);
                    if (!r || !r.ok) toast((r && r.error) || '文件不存在', 'error');
                } else if (action === 'raw') {
                    const r = await api.openTaskRawDir(id);
                    if (!r || !r.ok) toast((r && r.error) || '原始分片目录不存在', 'error');
                } else if (action === 'remove') {
                    const r = await api.removeTask(id);
                    if (!r || !r.ok) toast((r && r.error) || '删除失败', 'error');
                } else if (action === 'retry') {
                    const r = task.type === 'capture'
                        ? await api.addCapture({ url: task.url })
                        : await api.addDownload({
                            url: task.url,
                            quality: task.quality || state.settings.quality,
                            options: {
                                playlist: !!state.settings.playlist,
                                subtitles: !!state.settings.subtitles,
                                cookies: state.settings.cookies || 'none',
                                keepBuffering: state.settings.keepBuffering !== false,
                            },
                        });
                    if (!r || !r.ok) toast((r && r.error) || '重试失败', 'error');
                    else toast('已重新加入队列', 'success');
                } else if (action === 'capture') {
                    const r = await api.addCapture({ url: task.url });
                    if (!r || !r.ok) toast((r && r.error) || '添加捕获任务失败', 'error');
                    else toast('已改用网页捕获并加入队列', 'success');
                }
            } catch (err) {
                toast(`操作失败：${err.message}`, 'error');
            } finally {
                btn.disabled = false;
            }
        });
    }

    async function init() {
        bindEvents();
        window.addEventListener('beforeunload', () => {
            if (typeof unsubscribe === 'function') unsubscribe();
        });
        const unsubscribe = api.onState((next) => render(next));
        try {
            const initial = await api.getState();
            render(initial);
            await initLegal();
            if (initial.tools && initial.tools.ytDlp && !initial.tools.ytDlp.ok) {
                toast('yt-dlp 引擎未就绪，请检查安装目录 resources\\bin 下的可执行文件', 'error');
            }
        } catch (err) {
            toast(`初始化失败：${err.message}`, 'error');
        }
        $('urlInput').focus();
    }

    init();
})();
