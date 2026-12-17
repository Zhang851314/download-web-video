/* download-web-videos - main-world MSE hook (injected by preload.js via webFrame.executeJavaScript) */
(() => {
    'use strict';

    const VERSION = '1.0.0';
    const bridge = window.__mdcCaptureBridge;
    if (!bridge || typeof bridge.chunk !== 'function') return;
    if (window.__mdcCaptureHook && window.__mdcCaptureHook.version === VERSION) return;

    const patchedMediaSources = new WeakSet();

    function diagnostic(message) {
        try { bridge.diag(String(message).slice(0, 500)); } catch (_) { /* ignore */ }
    }

    function randomUid() {
        const bytes = new Uint8Array(16);
        try {
            crypto.getRandomValues(bytes);
        } catch (_) {
            for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
        }
        let out = '';
        for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
        return out;
    }

    function isMediaSource(obj) {
        try {
            if (typeof MediaSource !== 'undefined' && obj instanceof MediaSource) return true;
            if (typeof ManagedMediaSource !== 'undefined' && obj instanceof ManagedMediaSource) return true;
        } catch (_) { /* ignore */ }
        return false;
    }

    function wrapSourceBuffer(sb, mimeType) {
        if (!sb || typeof sb.appendBuffer !== 'function') return;
        const uid = randomUid();
        const mime = String(mimeType || (typeof sb.mimeType === 'string' ? sb.mimeType : '')).slice(0, 240);
        const originalAppend = sb.appendBuffer;
        sb.appendBuffer = function patchedAppendBuffer(source) {
            try {
                // Snapshot the bytes before the page or the decoder can reuse/neuter the buffer.
                bridge.chunk(uid, mime, source);
            } catch (err) {
                diagnostic(`chunk failed uid=${uid}: ${err && err.message ? err.message : err}`);
            }
            return originalAppend.apply(this, arguments);
        };
        diagnostic(`sourcebuffer uid=${uid} mime=${mime}`);
    }

    function wrapMediaSource(ms) {
        if (patchedMediaSources.has(ms)) return;
        patchedMediaSources.add(ms);
        const originalAddSourceBuffer = ms.addSourceBuffer;
        if (typeof originalAddSourceBuffer !== 'function') return;
        ms.addSourceBuffer = function patchedAddSourceBuffer(mimeType) {
            const sb = originalAddSourceBuffer.apply(this, arguments);
            try { wrapSourceBuffer(sb, mimeType); } catch (err) {
                diagnostic(`wrapSourceBuffer failed: ${err && err.message ? err.message : err}`);
            }
            return sb;
        };
        try {
            const originalEndOfStream = ms.endOfStream;
            if (typeof originalEndOfStream === 'function') {
                ms.endOfStream = function patchedEndOfStream() {
                    const result = originalEndOfStream.apply(this, arguments);
                    diagnostic(`__MDC_MEDIA_EVENT__ END_OF_STREAM readyState=${this.readyState}`);
                    return result;
                };
            }
        } catch (err) {
            diagnostic(`wrap endOfStream failed: ${err && err.message ? err.message : err}`);
        }
    }

    const originalCreateObjectURL = URL.createObjectURL;
    URL.createObjectURL = function patchedCreateObjectURL(obj) {
        try {
            if (isMediaSource(obj)) wrapMediaSource(obj);
        } catch (err) {
            diagnostic(`wrapMediaSource failed: ${err && err.message ? err.message : err}`);
        }
        return originalCreateObjectURL.apply(this, arguments);
    };

    try {
        Object.defineProperty(window, '__mdcCaptureHook', {
            value: Object.freeze({ version: VERSION, installedAt: Date.now() }),
            writable: false,
            enumerable: false,
            configurable: false,
        });
    } catch (_) { /* marker is diagnostic only */ }
    try {
        document.addEventListener('ended', (event) => {
            const target = event.target;
            if (target && (target.tagName === 'VIDEO' || target.tagName === 'AUDIO')) {
                diagnostic(`__MDC_MEDIA_EVENT__ ENDED ${target.tagName} duration=${target.duration}`);
            }
        }, true);
    } catch (_) { /* diagnostic hint only */ }
    const pauseResumeHistory = new WeakMap();
    function resumeAfterPause(video) {
        if (!bridge.autoResume || !video || video.tagName !== 'VIDEO') return;
        if (video.ended || !video.paused) return;
        const now = Date.now();
        const history = (pauseResumeHistory.get(video) || []).filter((t) => now - t < 15000);
        // Avoid fighting a site/DRM error or an intentional teardown forever.
        if (history.length >= 4) return;
        history.push(now);
        pauseResumeHistory.set(video, history);
        setTimeout(() => {
            try {
                if (!video.isConnected || video.ended || !video.paused) return;
                // Silent continuation: the user wanted to pause watching, not necessarily stop fetching.
                if (!video.muted) video.muted = true;
                const played = video.play();
                if (played && typeof played.then === 'function') {
                    played.then(() => {
                        diagnostic(`__MDC_MEDIA_EVENT__ AUTO_RESUME OK paused=${video.paused} muted=${video.muted} rate=${video.playbackRate}`);
                    }).catch((err) => {
                        diagnostic(`__MDC_MEDIA_EVENT__ AUTO_RESUME_FAILED ${err && err.message ? err.message : err}`);
                    });
                } else {
                    diagnostic(`__MDC_MEDIA_EVENT__ AUTO_RESUME OK paused=${video.paused} muted=${video.muted} rate=${video.playbackRate}`);
                }
            } catch (err) {
                diagnostic(`__MDC_MEDIA_EVENT__ AUTO_RESUME_FAILED ${err && err.message ? err.message : err}`);
            }
        }, 280);
    }
    try {
        document.addEventListener('pause', (event) => {
            const target = event.target;
            if (target && target.tagName === 'VIDEO') resumeAfterPause(target);
        }, true);
    } catch (_) { /* optional behaviour */ }
    function isCustomSchemeBlocked(raw) {
        const s = String(raw || '').trim();
        if (!s || !/^[a-z][a-z0-9+.-]*:/i.test(s)) return false;
        return !/^(https?:|about:|blob:|data:|javascript:)/i.test(s);
    }
    try {
        document.addEventListener('click', (event) => {
            const target = event.target;
            const anchor = target && typeof target.closest === 'function' ? target.closest('a[href], area[href]') : null;
            if (!anchor) return;
            const href = anchor.getAttribute('href') || '';
            if (isCustomSchemeBlocked(href)) {
                event.preventDefault();
                event.stopImmediatePropagation();
                diagnostic(`__MDC_MEDIA_EVENT__ BLOCKED_CUSTOM_SCHEME click ${href.slice(0, 180)}`);
            }
        }, true);
        const originalWindowOpen = window.open;
        if (typeof originalWindowOpen === 'function') {
            window.open = function patchedWindowOpen(url) {
                if (isCustomSchemeBlocked(url)) {
                    diagnostic(`__MDC_MEDIA_EVENT__ BLOCKED_CUSTOM_SCHEME window.open ${String(url).slice(0, 180)}`);
                    return null;
                }
                return originalWindowOpen.apply(this, arguments);
            };
        }
    } catch (_) { /* best-effort external-protocol guard */ }
    diagnostic(`hook installed ${VERSION} at ${location.href} readyState=${document.readyState}`);
})();
