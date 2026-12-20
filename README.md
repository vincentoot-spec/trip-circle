# 旅伴圈 TripCircle

專為**個人私藏**與**家人、朋友共同出遊**設計的繁體中文、手機優先（Mobile-First）旅遊協作 Web / PWA。

> 本專案借鏡 GitHub 頂尖開源旅遊專案的設計精華：[`liketrek/TREK`](https://github.com/liketrek/TREK)（跨旅程靈感收藏與協作行程）、[`itskovacs/trip`](https://github.com/itskovacs/trip)（極簡地圖興趣點管理），並預留延伸模組插槽參考 [`spliit-app/spliit`](https://github.com/spliit-app/spliit)（親友分帳）與 [`AdventureLog`](https://github.com/seanmorley15/AdventureLog)（足跡回憶）。

## 核心功能

1. **多空間旅遊圈（Circles）**：可建立「個人私藏」、「家庭旅遊圈」、「好友出遊團」，並透過邀請連結（`/join/:code`）傳到 LINE 讓親友以 Google 帳號一鍵登入加入共編。
2. **三合一快速收藏靈感**：
   - 貼上文章、IG、Threads 或地圖分享網址，由後端具 SSRF 防護的 `/api/unfurl` 自動擷取標題與圖文預覽。
   - 整合 Google Places API (New) 搜尋真實地點並綁定地圖座標。
   - 支援純文字推薦筆記、目的地與五大分類（美食／景點／住宿／體驗／購物）。
3. **親友「想去」投票與討論**：成員即時投票、依票數排序篩選，並在靈感卡下留言討論。
4. **智慧分天順路排程**：從靈感庫勾選想去的點與天數，透過 **K-Means 地理群聚分天 ＋ Nearest-Neighbor / 2-Opt 最短路徑排序** 自動產出每日行程，亦可手動調整順序、時間、交通備註與跨天搬移。
5. **Google Maps 動線與免登入「手機出遊手冊」（`/guide/:tripId`）**：支援編號圖釘、後端 `/api/routes` 路線繪製、一鍵開啟 Google Maps 導航，以及專為長輩閱讀設計的大字級免登入唯讀手冊。
6. **模組化延伸服務註冊表（`src/extensions/registry.tsx`）**：
   - 已啟用：**行前準備＆打包分工清單**（`checklist`）、**航班住宿＆訂位代號備忘**（`logistics`）。
   - 預留插槽：**親友多幣別分帳**（`expenses`）、**旅途回憶與足跡打卡**（`memories`）。

## 專案結構

```text
trip-circle/
├── server.js                      # Express 後端：Maps 雙金鑰代理、SSRF 防護預覽擷取、邀請碼兌換
├── firestore.rules                # Firestore Enterprise 安全規則（已通過獨立稽核）
├── firebase-blueprint.json        # 資料模型藍圖
├── firebase-applet-config.json    # Firebase Web App 與具名資料庫設定
├── src/
│   ├── App.tsx                    # 主路由（首頁 / /join/:code / /guide/:tripId）與即時監聽
│   ├── types.ts                   # 資料型別與序列化工具
│   ├── index.css                  # 暖砂白旅行雜誌風 Vanilla CSS 設計系統
│   ├── lib/
│   │   ├── firebase.ts            # Firebase Auth (Google Sign-In) & Firestore SDK
│   │   ├── ssrfGuard.mjs          # 後端網址擷取 SSRF 安全防禦模組
│   │   └── tripScheduler.mjs      # 智慧分天群聚與 2-Opt 順路排程演算法
│   ├── extensions/
│   │   └── registry.tsx           # 模組化延伸服務插槽註冊表
│   └── components/
│       ├── CircleWorkspace.tsx    # 旅遊圈切換、靈感牆、投票與留言抽屜
│       ├── AddSpotModal.tsx       # 三合一收藏靈感彈窗
│       ├── TripPlannerView.tsx    # 智慧排程精靈與每日行程編輯器
│       ├── TripMapPanel.tsx       # Google Maps 互動地圖與外部導航連結
│       └── PublicGuideView.tsx    # 免登入大字級手機出遊手冊
└── tests/
    └── tripCircle.test.mjs        # Node 22 內建單元測試
```

## 本機開發與測試

```bash
# 1. 安裝相依套件
npm install

# 2. 執行單元測試（SSRF 防護與智慧排程演算法）
npm test

# 3. 檢查後端語法
node --check server.js

# 4. 啟動開發環境（需同時開兩個終端機）
npm run server   # http://localhost:3001 (後端 API)
npm run dev      # http://localhost:5173 (前端 Vite，自動代理 /api)
```

## 部署至 Google Cloud Run（專案：`trip-circle-261220`）

目前專案 `trip-circle-261220` 已建立但尚未連結計費帳戶。未來準備上線給親友使用時，請依序完成：

### 1. 連結計費帳戶並啟用核心 API

前往 [連結計費帳戶](https://console.cloud.google.com/billing/linkedaccount?project=trip-circle-261220) 綁定後，執行：

```bash
gcloud services enable \
  run.googleapis.com \
  firebase.googleapis.com \
  firestore.googleapis.com \
  firebaserules.googleapis.com \
  identitytoolkit.googleapis.com \
  secretmanager.googleapis.com \
  maps-backend.googleapis.com \
  places.googleapis.com \
  routes.googleapis.com \
  --project="trip-circle-261220" --quiet
```

### 2. 建立 Firebase Web App、具名 Firestore Enterprise 資料庫與 Google 登入

```bash
APP_ID=$(gcloud alpha firebase apps create \
  --project="trip-circle-261220" --platform=web --display-name="TripCircle" \
  --format="value(appId)" --quiet)

gcloud alpha firebase apps sdk-config "${APP_ID}" --project="trip-circle-261220" --quiet > firebase-applet-config.json
# 記得於 firebase-applet-config.json 補上 "firestoreDatabaseId": "trip-circle-db"

gcloud firestore databases create \
  --project="trip-circle-261220" --database="trip-circle-db" --location="us-east1" \
  --edition=enterprise --enable-firestore-data-access --enable-realtime-updates --quiet

gcloud alpha firebase auth providers enable \
  --project="trip-circle-261220" --app="${APP_ID}" \
  --display-name="TripCircle" --support-email="<YOUR_EMAIL>" \
  --redirect-uris="http://localhost" --quiet

gcloud alpha firebase security-rules release "cloud.firestore/trip-circle-db" \
  --source=firestore.rules --project="trip-circle-261220" --quiet
```

### 3. 設定 Google Maps Platform 雙金鑰（`BYOP` 標準專案）

前往 [Google Cloud Maps 憑證頁面](https://console.cloud.google.com/google/maps-apis/credentials?utm_campaign=gmp_git_agentskills_v1) 建立並分別限制兩組金鑰：
- **Client Key（前端地圖顯示）**：填入 `.env` 的 `VITE_GOOGLE_MAPS_API_KEY`（限 HTTP Referrer 網域與 `maps-backend.googleapis.com`）。
- **Server Key（後端 Places / Routes 代理）**：本機開發填入 `.env` 的 `GOOGLE_MAPS_API_KEY`；上線至 Cloud Run 時請存入 **Secret Manager** 並透過 `--set-secrets` 掛載（限 `places.googleapis.com` 與 `routes.googleapis.com`）。

### 4. 打包並部署至 Cloud Run

```bash
npm install
npm run build

CLOUDSDK_CORE_INTERACTIVE_UX_STYLE=OFF gcloud alpha run deploy trip-circle \
  --project="trip-circle-261220" \
  --source . --no-build --base-image=nodejs22 --run-upload \
  --region="us-east1" --allow-unauthenticated \
  --set-secrets="GOOGLE_MAPS_API_KEY=<SECRET_NAME>:latest" \
  --labels=managed-by=antigravity --quiet
```

部署完成後，記得將 Cloud Run 網址加入 Firebase Auth 授權網域與 Maps Client Key 的 HTTP Referrer 允許清單。

## 安全與授權說明

- 內附的 `firestore.rules` 為原型安全規則（Prototype Rules），開放正式大規模使用前請務必依需求再度檢視。
- 本專案不包含或寫死任何 API Key；`.env*` 檔案已於 `.gitignore` 與 `.gcloudignore` 完整排除。
