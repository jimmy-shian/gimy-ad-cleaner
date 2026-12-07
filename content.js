/*
 * Gimy m3u8 廣告清除器 v1.2（含完整診斷）
 *
 * 原理：Gimy 的片中廣告是資源站 CDN 產生 m3u8 時縫進清單的，各 CDN 手法不同：
 *       - fengbao14 型：廣告在 /video/adjump/time/....ts
 *       - modujx17 型：廣告偽裝成另一個影片目錄
 *       共同點：廣告用 #EXT-X-DISCONTINUITY 包夾、整塊來自「非正片主目錄」。
 *
 * v1.2 重點：
 *       1. 不再依賴「網址含 .m3u8」判斷——XHR 一律裝 lazy getter（看內容是否
 *          含 #EXTM3U）；fetch 看 content-type（mpegurl）或網址。
 *       2. 每一份 manifest 都印出診斷摘要（幾段/幾秒、每個區塊的目錄與去留），
 *          即使一個廣告都沒移除也印——避免重廣告清單無聲溜過。
 */
(() => {
  'use strict';

  const AD_PATTERN = /\/adjump\//i;      // 保險用特徵；主判斷不依賴路徑
  const M3U8_RE = /\.m3u8([?#]|$)/i;
  const MPEGURL_CT = /mpegurl|m3u8/i;
  const DISC = '#EXT-X-DISCONTINUITY';

  function dirOf(uri) {
    const i = uri.lastIndexOf('/');
    return i >= 0 ? uri.slice(0, i + 1) : '(root)';
  }
  function shortUrl(u) {
    u = String(u || '').replace(/^https?:\/\//, '');
    return u.length > 70 ? u.slice(0, 67) + '...' : u;
  }

  let cacheRaw = null;
  let cacheOut = null;

  function cleanPlaylist(text, urlHint) {
    if (text === cacheRaw) return cacheOut;
    let out = text;
    if (text && text.indexOf('#EXTM3U') !== -1) {
      const isMedia = text.indexOf('#EXTINF') !== -1;
      const lines = text.split(/\r?\n/);

      if (!isMedia) {
        console.info('[gimy-ad-clean] master playlist（不處理）: ' + shortUrl(urlHint));
      } else {
        // ---- 正片主目錄 = 分段數最多的來源目錄 ----
        const dirCount = new Map();
        for (const raw of lines) {
          const t = raw.trim();
          if (!t || t.startsWith('#') || M3U8_RE.test(t)) continue;
          const d = dirOf(t);
          dirCount.set(d, (dirCount.get(d) || 0) + 1);
        }
        let mainDir = null;
        let maxCount = 0;
        for (const [d, c] of dirCount) {
          if (c > maxCount) { mainDir = d; maxCount = c; }
        }

        // ---- header 永遠保留 ----
        let headEnd = 0;
        while (headEnd < lines.length) {
          const t = lines[headEnd].trim();
          if ((t && !t.startsWith('#')) || t.indexOf('#EXTINF') === 0) break;
          headEnd++;
        }
        const header = lines.slice(0, headEnd);

        // ---- 依 DISCONTINUITY 切 run，順便收集診斷資訊 ----
        const runs = [];
        let cur = [];
        for (let i = headEnd; i < lines.length; i++) {
          if (lines[i].trim() === DISC) { runs.push(cur); cur = []; }
          else cur.push(lines[i]);
        }
        runs.push(cur);

        const kept = header.length ? [header.join('\n')] : [];
        const runInfo = [];
        let removedSegs = 0, removedRuns = 0, totalSegs = 0, totalDur = 0, lastWasRun = false;

        for (const runLines of runs) {
          let uriCount = 0, foreign = 0, adHit = 0, hasVariant = false, dur = 0;
          for (const raw of runLines) {
            const t = raw.trim();
            if (t.startsWith('#EXTINF:')) { dur += parseFloat(t.slice(8)) || 0; continue; }
            if (!t || t.startsWith('#')) continue;
            if (M3U8_RE.test(t)) { hasVariant = true; continue; }
            uriCount++;
            if (AD_PATTERN.test(raw)) adHit++;
            if (dirOf(t) !== mainDir) foreign++;
          }
          totalDur += dur;
          if (uriCount === 0 && !hasVariant) continue; // 純標籤 run，忽略不列
          totalSegs += uriCount;
          const isAd = uriCount > 0 && !hasVariant && mainDir !== null &&
                       (adHit === uriCount || foreign === uriCount);
          runInfo.push('#' + runInfo.length + ':' + uriCount + '段/' + dur.toFixed(0) + 's' +
                       (isAd ? '[刪]' : '[留]') + ' ' + (uriCount ? dirOf(runLines.find((l) => {
                         const t = l.trim();
                         return t && !t.startsWith('#') && !M3U8_RE.test(t);
                       }) || '') : '(variant)'));
          if (isAd) {
            removedSegs += uriCount;
            removedRuns++;
            const endlist = runLines.filter((l) => l.trim() === '#EXT-X-ENDLIST');
            if (endlist.length) { kept.push(endlist.join('\n')); lastWasRun = false; }
            continue;
          }
          if (lastWasRun) kept.push(DISC);
          kept.push(runLines.join('\n'));
          lastWasRun = true;
        }

        console.info('[gimy-ad-clean] manifest ' + shortUrl(urlHint) +
                     '\n  原始 ' + totalSegs + ' 段 / ' + totalDur.toFixed(0) + ' 秒 (' +
                     (totalDur / 60).toFixed(1) + ' 分), 主目錄: ' + (mainDir || '?') +
                     '\n  ' + runInfo.join('\n  ') +
                     '\n  ⇒ 移除 ' + removedRuns + ' 個廣告區塊 / ' + removedSegs + ' 個分段');

        if (removedRuns > 0) out = kept.join('\n');
      }
    }
    cacheRaw = text;
    cacheOut = out;
    return out;
  }

  // ---------- 阻止 native HLS 播放（v1.3 關鍵修復）----------
  // AliPlayer 會問瀏覽器「你會不會播 HLS？」（canPlayType('application/vnd.apple.mpegurl')）。
  // 若瀏覽器（新版 Chromium / 某些擴充套件）回答會，它就把 video.src 直接設成 m3u8 網址，
  // manifest 由媒體層自己去抓 —— 完全繞過頁面 JS，我們清掉的清單根本沒被使用。
  // 把 canPlayType 對 mpegurl 回報為不支援，逼它改走 MSE（blob:），
  // manifest 就會經過頁面的 XHR/fetch → 被上面的清洗邏輯處理。
  try {
    const oCPT = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (type) {
      if (/mpegurl/i.test(String(type || ''))) return '';
      return oCPT.call(this, type);
    };
  } catch (e) { /* ignore */ }

  // ---------- hook XMLHttpRequest ----------
  // 一律裝 lazy getter（成本極低），讀到內容時才判斷是否 manifest。
  const XHR = XMLHttpRequest.prototype;
  const origOpen = XHR.open;
  const origSend = XHR.send;
  const descText = Object.getOwnPropertyDescriptor(XHR, 'responseText');
  const descResp = Object.getOwnPropertyDescriptor(XHR, 'response');

  XHR.open = function (method, url) {
    this.__gimyUrl = String(url || '');
    return origOpen.apply(this, arguments);
  };

  XHR.send = function () {
    const xhr = this;
    if (!xhr.__gimyHooked) {
      xhr.__gimyHooked = true;
      if (descText) {
        try {
          Object.defineProperty(xhr, 'responseText', {
            configurable: true,
            get: function () {
              const raw = descText.get.call(this);
              if (typeof raw !== 'string' || raw.indexOf('#EXTM3U') === -1) return raw;
              return cleanPlaylist(raw, xhr.__gimyUrl);
            }
          });
        } catch (e) { /* ignore */ }
      }
      if (descResp) {
        try {
          Object.defineProperty(xhr, 'response', {
            configurable: true,
            get: function () {
              const resp = descResp.get.call(this);
              const rt = this.responseType;
              if (rt === 'text' || rt === '') {
                if (typeof resp !== 'string' || resp.indexOf('#EXTM3U') === -1) return resp;
                return cleanPlaylist(resp, xhr.__gimyUrl);
              }
              if (rt === 'arraybuffer' && resp && resp.byteLength) {
                const ct = String(this.getResponseHeader('content-type') || '');
                if (!MPEGURL_CT.test(ct) && !M3U8_RE.test(xhr.__gimyUrl)) return resp;
                try {
                  const raw = new TextDecoder().decode(resp);
                  if (raw.indexOf('#EXTM3U') === -1) return resp;
                  const cleaned = cleanPlaylist(raw, xhr.__gimyUrl);
                  if (cleaned !== raw) return new TextEncoder().encode(cleaned).buffer;
                } catch (e) { /* ignore */ }
              }
              return resp;
            }
          });
        } catch (e) { /* ignore */ }
      }
    }
    return origSend.apply(this, arguments);
  };

  // ---------- hook fetch ----------
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function () {
      const args = arguments;
      const input = args[0];
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const p = origFetch.apply(this, args);
      const maybe = M3U8_RE.test(String(url));
      return p.then((resp) => {
        if (!resp) return resp;
        if (!maybe) {
          let ct = '';
          try { ct = resp.headers.get('content-type') || ''; } catch (e) { /* ignore */ }
          if (!MPEGURL_CT.test(ct)) return resp;
        } else if (resp && !resp.ok) {
          return resp;
        }
        return resp.clone().text().then((raw) => {
          if (raw.indexOf('#EXTM3U') === -1) return resp;
          const cleaned = cleanPlaylist(raw, url);
          if (cleaned === raw) return resp;
          const r2 = new Response(cleaned, {
            status: resp.status,
            statusText: resp.statusText,
            headers: resp.headers
          });
          try { Object.defineProperty(r2, 'url', { value: resp.url, configurable: true }); } catch (e) { /* ignore */ }
          return r2;
        }).catch(() => resp);
      });
    };
  }
})();
