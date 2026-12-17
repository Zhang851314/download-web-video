/* Shared URL extraction helpers: used by main process (require) and renderer (window.MDCUrlUtils). */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.MDCUrlUtils = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const KNOWN_MEDIA_HOSTS = [
        'douyin.com', 'iesdouyin.com', 'bilibili.com', 'b23.tv', 'bili2233.cn',
        'youtube.com', 'youtu.be', 'tiktok.com', 'kuaishou.com', 'xiaohongshu.com',
        'xhslink.com', 'weibo.com', 'weibo.cn', 'ixigua.com', 'toutiao.com',
        'iqiyi.com', 'v.qq.com', 'mgtv.com', 'youku.com', 'haokan.baidu.com',
        'twitter.com', 'x.com', 'instagram.com', 'facebook.com', 'vimeo.com',
        'twitch.tv', 'reddit.com', 'dailymotion.com', 'soundcloud.com',
    ];

    function cleanText(text) {
        return String(text == null ? '' : text)
            .replace(/[\u200B-\u200D\uFEFF\u2060]/g, '')
            .replace(/\r\n?/g, '\n')
            .trim();
    }

    function trimUrlTail(value) {
        let s = String(value || '').trim();
        let changed = true;
        while (changed && s) {
            changed = false;
            const last = s.slice(-1);
            if ('.,;:!?，。；：！？、…"\'”’'.includes(last)) {
                s = s.slice(0, -1);
                changed = true;
                continue;
            }
            if ('）】》」』'.includes(last)) {
                s = s.slice(0, -1);
                changed = true;
                continue;
            }
            if (last === ')' && (s.split('(').length < s.split(')').length)) {
                s = s.slice(0, -1);
                changed = true;
                continue;
            }
            if (last === ']' && (s.split('[').length < s.split(']').length)) {
                s = s.slice(0, -1);
                changed = true;
                continue;
            }
            if (last === '}' && (s.split('{').length < s.split('}').length)) {
                s = s.slice(0, -1);
                changed = true;
            }
        }
        return s;
    }

    function parseCandidate(candidate) {
        const cleaned = trimUrlTail(candidate);
        if (!cleaned) return null;
        try {
            const u = new URL(cleaned);
            if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
            if (!u.hostname) return null;
            return { raw: cleaned, url: u };
        } catch (_) {
            return null;
        }
    }

    function scoreCandidate(item) {
        const host = item.url.hostname.toLowerCase();
        let score = 0;
        if (KNOWN_MEDIA_HOSTS.some((h) => host === h || host.endsWith('.' + h))) score += 100;
        if (item.url.protocol === 'https:') score += 2;
        if (item.url.pathname && item.url.pathname !== '/') score += 1;
        // Prefer links earlier in the share text slightly when equally good.
        return score;
    }

    function extractUrlFromText(text) {
        const s = cleanText(text);
        if (!s) return null;
        const candidates = [];

        // 1) Explicit http(s) links anywhere in the text.
        const directRe = /https?:\/\/[^\s<>"'`，。！？、；：（）【】《》「」『』]+/gi;
        let m;
        while ((m = directRe.exec(s)) !== null) {
            const p = parseCandidate(m[0]);
            if (p) candidates.push({ ...p, index: m.index });
        }
        if (candidates.length) {
            candidates.sort((a, b) => scoreCandidate(b) - scoreCandidate(a) || a.index - b.index);
            return candidates[0].raw;
        }

        // 2) Bare domains such as v.douyin.com/xxxx/ or www.bilibili.com/video/BV...
        const bareRe = /(?:^|[\s（(【])((?:[a-zA-Z0-9-]+\.)+(?:com|cn|net|org|tv|me|be|io|cc|co|top|xyz|link|info|app|site|live|video|dev)(?::\d+)?(?:\/[^\s<>"'`，。！？、；：（）【】《》「」『』]*)?)/gi;
        const bare = [];
        while ((m = bareRe.exec(s)) !== null) {
            const p = parseCandidate('https://' + m[1]);
            if (p) bare.push({ ...p, index: m.index + (m[0].length - m[1].length) });
        }
        if (bare.length) {
            bare.sort((a, b) => scoreCandidate(b) - scoreCandidate(a) || a.index - b.index);
            return bare[0].raw;
        }
        return null;
    }

    function normalizeInputToUrl(text) {
        const extracted = extractUrlFromText(text);
        if (extracted) {
            const p = parseCandidate(extracted);
            if (p) return p.url.href;
        }
        // Fallback for a single token like "example.com/watch?v=1" or "localhost:8080/x"
        // that might not match the public TLD list.
        const s = cleanText(text);
        if (!s || /\s/.test(s)) return '';
        const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s);
        if (!hasScheme && !/[.]/.test(s) && !/^localhost(?::\d+)?(?:\/|$)/i.test(s)) return '';
        const candidate = hasScheme ? s : 'https://' + s;
        const p = parseCandidate(candidate);
        if (!p) return '';
        const host = p.url.hostname.toLowerCase();
        const looksLikeHost = host.includes('.') || host === 'localhost' || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
        return looksLikeHost ? p.url.href : '';
    }

    /**
     * Convert page variants that yt-dlp's extractor does not recognize into its canonical form.
     * Douyin's desktop "jingxuan?modal_id=<id>" pages are one such case.
     */
    function canonicalizeForYtDlp(raw) {
        let u;
        try { u = new URL(raw); } catch (_) { return raw; }
        const host = u.hostname.toLowerCase();
        if (host === 'douyin.com' || host.endsWith('.douyin.com') || host.endsWith('.iesdouyin.com')) {
            const modalId = u.searchParams.get('modal_id') || u.searchParams.get('vid') || u.searchParams.get('aweme_id');
            if (modalId && /^\d{8,}$/.test(modalId)) return `https://www.douyin.com/video/${modalId}`;
            const m = u.pathname.match(/\/video\/(\d{8,})/) || u.pathname.match(/\/share\/video\/(\d{8,})/);
            if (m) return `https://www.douyin.com/video/${m[1]}`;
        }
        return u.href;
    }

    return { extractUrlFromText, normalizeInputToUrl, canonicalizeForYtDlp };
});
