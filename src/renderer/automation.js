'use strict';

(() => {
    const api = window.mdcAutomation;
    const $ = (id) => document.getElementById(id);
    if (!api) {
        document.body.innerHTML = '<div style="padding:40px;color:#fff;font-family:Segoe UI">自动化桥接初始化失败，请重新启动程序。</div>';
        return;
    }

    let busy = false;
    const entries = ['等待操作…'];

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function renderLog() {
        $('logBox').innerHTML = entries.map((e) => {
            const cls = e.type === 'ok' ? 'ok' : (e.type === 'err' ? 'err' : (e.type === 'warn' ? 'warn' : ''));
            const text = typeof e === 'string' ? e : e.text;
            return `<span class="${cls}">${esc(text)}</span>`;
        }).join('\n');
        const box = $('logBox');
        box.scrollTop = box.scrollHeight;
    }

    function addLog(text, type = 'info') {
        const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
        entries.push({ text: `[${stamp}] ${text}`, type });
        if (entries.length > 200) entries.shift();
        renderLog();
    }

    function renderApp(app) {
        const stageClass = app.stage === 1 ? 's1' : 's2';
        const stageLabel = app.stage === 1 ? '阶段 1 · 官方接口' : '阶段 2 · 桌面自动化';
        const actions = (app.actions || []).map((a, idx) => {
            const violet = app.stage === 2 ? ' violet' : '';
            const title = a.available ? '' : ' title="未检测到安装，动作不可用"';
            return `<button class="btn btn-action${violet}" type="button" data-app="${esc(app.id)}" data-action="${esc(a.id)}" data-index="${idx}" data-confirm="${esc(a.confirm || '')}" ${a.available ? '' : 'disabled'}${title}>${esc(a.label)}</button>`;
        }).join('');
        return `<article class="app-card ${app.installed ? '' : 'missing'}" data-app="${esc(app.id)}">
            <div class="app-top">
                <span class="stage ${stageClass}">${stageLabel}</span>
                <span class="state-pill ${app.installed ? 'ok' : 'no'}">${app.installed ? '已检测到安装' : '未检测到安装'}</span>
            </div>
            <h2 class="app-name">${esc(app.name)}</h2>
            <div class="connector">${esc(app.connector)}</div>
            <p class="app-note">${esc(app.note)}</p>
            <div class="app-path" title="${esc(app.path || '')}">${esc(app.path || '未找到可执行文件；可安装后重试，或用 data/automation-paths.json 指定路径')}</div>
            <div class="app-actions">${actions}</div>
        </article>`;
    }

    async function runAction(button) {
        if (busy) return;
        const appId = button.dataset.app;
        const actionId = button.dataset.action;
        const label = button.textContent.trim();
        const confirmText = button.dataset.confirm;
        if (confirmText && !window.confirm(confirmText)) return;
        busy = true;
        const all = [...document.querySelectorAll('.app-actions button')];
        all.forEach((b) => { b.dataset.wasDisabled = b.disabled ? '1' : '0'; b.disabled = true; });
        addLog(`执行：${label} …`);
        try {
            const result = await api.run({ appId, actionId, confirmed: !!confirmText });
            if (result && result.ok) {
                addLog(`成功：${result.message || '完成'}`, 'ok');
                if (result.steps && result.steps.length) {
                    result.steps.forEach((s, i) => addLog(`  ${i + 1}. ${s}`));
                }
                if (result.scriptPath) addLog(`脚本：${result.scriptPath}`);
                if (result.path) addLog(`输出：${result.path}`);
            } else {
                addLog(`失败：${(result && result.error) || '未知错误'}`, 'err');
            }
        } catch (err) {
            addLog(`异常：${err && err.message ? err.message : err}`, 'err');
        } finally {
            busy = false;
            all.forEach((b) => { b.disabled = b.dataset.wasDisabled === '1'; });
        }
    }

    async function init() {
        renderLog();
        $('btnClearLog').addEventListener('click', () => { entries.length = 0; entries.push('执行记录已清空。'); renderLog(); });
        $('btnOpenOutput').addEventListener('click', async () => {
            const r = await api.openOutput();
            if (!r || !r.ok) addLog(`打开输出目录失败：${(r && r.error) || '未知错误'}`, 'err');
        });
        $('appGrid').addEventListener('click', (event) => {
            const btn = event.target.closest('button[data-action]');
            if (btn) runAction(btn);
        });
        try {
            const catalog = await api.getCatalog();
            const apps = catalog.apps || [];
            const installed = apps.filter((a) => a.installed).map((a) => a.name);
            $('catalogState').textContent = `探测完成：本机已安装 ${installed.length}/6 款${installed.length ? '（' + installed.join('、') + '）' : ''}。未安装的软件保留官方脚本生成动作或待安装后启用。`;
            $('appGrid').innerHTML = apps.map(renderApp).join('');
            addLog(`工具目录已加载，输出目录：${catalog.outputRoot}`, 'info');
        } catch (err) {
            $('catalogState').textContent = '探测软件安装情况失败。';
            addLog(`目录载入失败：${err.message}`, 'err');
        }
    }

    init();
})();
