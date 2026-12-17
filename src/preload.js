'use strict';

/**
 * Capture-window preload.
 * Runs in an isolated world (contextIsolation: true, sandbox: true) and exposes
 * only a tiny one-way bridge to the injected main-world hook. The hook itself
 * is injected with webFrame.executeJavaScript before the page scripts run.
 */

const { contextBridge, ipcRenderer, webFrame } = require('electron');

function diagnostic(message) {
    try { ipcRenderer.send('capture:diag', `[preload] ${String(message).slice(0, 800)}`); } catch (_) { /* ignore */ }
}

function toBytes(data) {
    if (data == null) return null;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    // Cross-context copies occasionally expose the tagged-array shape as a plain object.
    if (Array.isArray(data)) return Uint8Array.from(data);
    const tag = Object.prototype.toString.call(data);
    if (tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]') {
        try { return new Uint8Array(data); } catch (_) { /* ignore */ }
    }
    if (tag === '[object Uint8Array]' || tag === '[object Uint8ClampedArray]') {
        try {
            const out = new Uint8Array(data.byteLength);
            out.set(data);
            return out;
        } catch (_) { /* ignore */ }
    }
    return null;
}

let autoResume = false;
try { autoResume = ipcRenderer.sendSync('capture:get-auto-resume') === true; } catch (_) { /* default off */ }

contextBridge.exposeInMainWorld('__mdcCaptureBridge', {
    autoResume,
    chunk(uid, mime, data) {
        try {
            if (typeof uid !== 'string' || !/^[0-9a-f]{32}$/.test(uid)) return;
            const bytes = toBytes(data);
            if (!bytes || !bytes.byteLength) return;
            ipcRenderer.send('capture:chunk', uid, String(mime || '').slice(0, 240), bytes);
        } catch (err) {
            diagnostic(`chunk bridge error: ${err && err.message ? err.message : err}`);
        }
    },
    diag(message) {
        diagnostic(message);
    },
});

try {
    const code = ipcRenderer.sendSync('capture:get-inject');
    if (code && typeof code === 'string') {
        const result = webFrame.executeJavaScript(code, false);
        if (result && typeof result.catch === 'function') {
            result.catch((err) => diagnostic(`executeJavaScript failed: ${err && err.message ? err.message : err}`));
        }
    } else {
        diagnostic('empty inject source');
    }
} catch (err) {
    diagnostic(`inject bootstrap failed: ${err && err.message ? err.message : err}`);
}
