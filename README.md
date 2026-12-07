# Gimy m3u8 廣告清除器

Chrome / Edge 擴充套件（Manifest V3），用來移除 Gimy（gimytv.biz）影片**中間的插播廣告**。
不是靠黑名單擋廣告，而是直接改寫播放清單（m3u8），讓廣告從源頭消失。

![icon](icons/icon128.png)

## 功能

- 移除影片播放清單中夾帶的廣告分段，影片無縫播放
- 進度條不再多出廣告時間（總片長 = 純正片長度）
- 拖曳跨過原廣告點不會卡頓
- 每份播放清單都有 Console 診斷摘要，方便確認效果

## 廣告原理（為什麼一般廣告阻擋器擋不掉）

Gimy 頁面本身不含影片，只是嵌入上游「資源站 CDN」的 m3u8 連結。
插播廣告是 **CDN 在產生播放清單時縫進去的**，目前觀察到兩種手法：

| CDN | 手法 |
|---|---|
| fengbao14 型 | 廣告放在 `/video/adjump/time/....ts`，路徑一眼可辨 |
| modujx17 型 | 廣告**偽裝成另一支影片的目錄**（如 `/20261119/xxxx/10137kb/hls/`） |

兩種手法的共同點：

1. 廣告都用 `#EXT-X-DISCONTINUITY` 標記包夾
2. 廣告分段的來源目錄和正片不同

因為廣告和正片**同一個網域**，用 uBlock 之類直接擋 TS 請求會讓 hls.js 以為是網路錯誤，
重試卡住幾秒甚至整個播放器報錯——所以「擋請求」是死路，必須「改寫清單」。

另外還有一個坑：新版 Chromium 的媒體層支援**原生 HLS**。播放器（AliPlayer）偵測到後
會直接把 `video.src` 設成 m3u8 網址，manifest 由瀏覽器媒體層自己去抓，
**完全繞過頁面 JavaScript**——頁面層怎麼改寫都沒用（v1.2 之前一直失敗的原因）。

## 運作方式

1. 在頁面 main world（`document_start`）攔截 XHR / fetch
2. 把 `canPlayType('application/vnd.apple.mpegurl')` 回報為不支援，
   逼播放器放棄原生 HLS、改走 MSE（`video.src` 變成 `blob:`），
   manifest 就一定會經過頁面 JS
3. 辨識 m3u8：網址含 `.m3u8`、content-type 為 `mpegurl`、或內容含 `#EXTM3U`
4. 統計「正片主目錄」= 清單中分段數最多的來源目錄
5. 依 `#EXT-X-DISCONTINUITY` 把清單切成區塊，整塊來自非主目錄
   （或命中 `/adjump/` 特徵）的區塊**整塊丟棄**，並保留一個 DISCONTINUITY 維持時間軸連續
6. 用 lazy getter 覆寫 `responseText` / `response`——不管播放器在哪個事件時機讀取，
   拿到的都是清洗後的內容

實測結果（真實清單驗證）：

- fengbao14 型：2 個廣告區塊 / 18 個分段，全數移除
- modujx17 型：5 個廣告區塊 / 30 個分段，全數移除
- 正片分段一根不少，master playlist 不受影響
- 修補後播放器總長由 4714 秒（含廣告）變為 4663 秒（純正片），原 5:00 廣告點直接是劇情

## 安裝

1. 下載或 `git clone` 本倉庫
2. 網址列輸入 `chrome://extensions`（Edge：`edge://extensions`）
3. 右上角開啟「**開發人員模式**」
4. 按「**載入未封裝項目**」，選擇本資料夾
5. 回到 Gimy 播放頁重新整理（建議 Ctrl+Shift+R）

需求：Chrome / Edge 111 以上（使用 `world: "MAIN"` 注入）。

## 驗證是否生效

播放頁按 F12 開 Console，會看到類似：

```
[gimy-ad-clean] manifest v.fengbao14.com/video/.../index.m3u8
  原始 1572 段 / 4714 秒 (78.6 分), 主目錄: (root)
  #0:100段/300s[留] (root) | #1:9段/26s[刪] /video/adjump/time/ | ...
  ⇒ 移除 2 個廣告區塊 / 18 個分段
```

同時播放器的總片長會比原本短（廣告的長度），原廣告時間點直接是劇情。

## 檔案結構

```
gimy-ad-cleaner/
├── manifest.json    # MV3 設定（注入 gimytv.biz，document_start + MAIN world + 所有 iframe）
├── content.js       # 核心邏輯：攔截 XHR/fetch、改寫 m3u8、阻止原生 HLS 繞過
├── icons/           # 擴充套件圖示（16/32/48/128/512）
└── README.md
```

## 客製調整

- **其他鏡像域名**：編輯 `manifest.json` 的 `"matches"` 加一行
- **廣告路徑特徵**：`content.js` 開頭的 `AD_PATTERN`（主判斷是目錄啟發式、不依賴路徑名稱，通常不需要改）

## 免責聲明

本專案僅供個人學習 HLS / m3u8 技術研究使用，請支持正版影音平台。
本套件不包含、也不散布任何影片內容或來源。
