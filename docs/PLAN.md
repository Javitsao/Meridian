# Meridian — 全球即時 3D 數位孿生戰情中心開發計劃書

> **專案代號**：Meridian（子午線）  
> **核心定位**：結合真實世界遙測資料（衛星軌道、民航航班、海運船舶、地質地震、海底光纜）的高效能 3D WebGL 戰情視覺化平台。  
> **視覺風格**：航太儀表、極簡軍規雷達、深色高對比 HUD（Heads-Up Display）。

---

## 1. 專案願景與核心目標

Meridian 的目標是在瀏覽器中打造一個「活著的地球」，讓使用者無需安裝任何軟體，打開網頁就能以 60 FPS 流暢檢視此刻地球表面與近地軌道上正在發生的宏觀動態。

### 核心體驗指標
1. **電影級視覺衝擊**：具備真實太陽直射點計算的日夜晨昏線（Day/Night Terminator）、夜間城市燈火、大氣層菲涅爾（Fresnel）散射光暈。
2. **極致渲染效能**：單一畫面同時承載 10,000+ 衛星、5,000+ 航班與 5,000+ 船舶仍維持穩定 60 FPS。
3. **真實互動探索**：支援點擊任意目標檢視即時遙測數據、鎖定鏡頭跟拍、繪製未來軌道預測線、開啟百倍速時間軸快轉，以及地表半徑雷達掃描查詢。
4. **高可用與零成本起步**：完全基於公開免費資料源與開源技術棧，並具備快取與離線回放降級機制，不怕外部 API 限流。

---

## 2. 技術選型 (Tech Stack)

### 前端（`apps/web`）
* **建置與框架**：Vite + React 18+ + TypeScript
* **3D 渲染引擎**：Three.js（搭配 `@react-three/fiber` 與 `@react-three/drei`，或純 Three.js 封裝以獲得極致效能控制）
* **狀態管理**：Zustand（極輕量，適合高頻率更新與非 React 渲染迴圈直接讀取 `getState()`）
* **軌道運算**：`satellite.js`（SGP4/SDP4 標準演算法），運行於獨立的 **Web Worker** 中
* **UI 與樣式**：Tailwind CSS + 等寬字體（如 `JetBrains Mono` / `IBM Plex Mono`）打造精密儀表板質感

### 後端資料代理層（`apps/server`）
* **執行環境**：Node.js (Fastify + TypeScript) 或 Go（推薦先用 Node.js/TypeScript 與前端共用型別定義）
* **即時通訊**：Native WebSocket (`ws` / `@fastify/websocket`)，支援二進位 `ArrayBuffer` 傳輸
* **記憶體快取**：原生 `Map` + 定時清理排程（單機即足夠應付數萬筆目標，進階可換 Redis）

---

## 3. 系統整體架構

```text
+---------------------------------------------------------------------------+
|                           外部公開遙測資料源                               |
|  CelesTrak (TLE) | OpenSky / adsb.lol (ADS-B) | AISStream (AIS) | USGS    |
+------------------+----------------------------+-----------------+---------+
                   | (每 2~4 小時)              | (定時輪詢 / WS) | (每 5 分鐘)
                   v                            v                 v
+---------------------------------------------------------------------------+
|                     Meridian Backend (資料聚合與代理層)                    |
|  - 隱藏 API Key 與解決 CORS 問題                                           |
|  - 統一限流保護（避免多使用者同時連線刷爆免費配額）                          |
|  - 記憶體狀態表（Hash Map 去重、過期實體 TTL 自動剔除）                     |
|  - 二進位封包壓縮（Float32Array 序列化，大幅降低傳輸頻寬）                  |
+-------------------------------------+-------------------------------------+
                                      | WebSocket (每 5~10 秒推播增量/快照)
                                      | REST API (靜態圖層 / 衛星 TLE 初始包)
                                      v
+---------------------------------------------------------------------------+
|                       Meridian Frontend (瀏覽器)                           |
|                                                                           |
|  +-----------------------------+       +-------------------------------+  |
|  | Web Worker (背景運算執行緒)  |       | Main Thread (主執行緒)         |  |
|  | - SGP4 衛星軌道即時推算      | ====> | - Three.js GPU 渲染管線        |  |
|  | - 二進位封包解碼             | Float |   - 自訂日夜與大氣 Shader      |  |
|  | - 球面座標轉換 (LatLon->XYZ) | 32Arr |   - InstancedMesh 批次繪製     |  |
|  +-----------------------------+       | - 緩衝插值 (SLERP) 平滑移動    |  |
|                                        | - React HUD 戰情介面           |  |
|                                        +-------------------------------+  |
+---------------------------------------------------------------------------+
```

---

## 4. 建議資料夾結構 (Monorepo)

建議在你的 `meridian/` 資料夾下採用 pnpm workspaces 管理前後端與共用型別：

```text
meridian/
├── package.json                 # Workspace 根設定
├── pnpm-workspace.yaml
├── MERIDIAN_PLAN.md             # 本計劃書
├── apps/
│   ├── web/                     # 前端 3D 戰情室應用
│   │   ├── public/
│   │   │   ├── textures/        # NASA 地球日/夜/雲層/地形高程貼圖
│   │   │   └── data/            # 靜態備用 TLE 與海底電纜 GeoJSON
│   │   ├── src/
│   │   │   ├── engine/          # 核心 Three.js 邏輯（與 React 解耦）
│   │   │   │   ├── Earth.ts             # 地球球體、晨昏線與大氣 Shader
│   │   │   │   ├── SatelliteLayer.ts    # 衛星 Points/InstancedMesh 與軌道線
│   │   │   │   ├── FlightLayer.ts       # 航班批次渲染與插值
│   │   │   │   ├── ShipLayer.ts         # 船舶批次渲染
│   │   │   │   ├── StaticLayers.ts      # 海底電纜、地震波紋
│   │   │   │   └── CameraController.ts  # 運鏡、平滑飛越與目標鎖定
│   │   │   ├── shaders/         # GLSL 著色器 (.vert / .frag)
│   │   │   │   ├── earth.vert
│   │   │   │   ├── earth.frag
│   │   │   │   ├── atmosphere.vert
│   │   │   │   └── atmosphere.frag
│   │   │   ├── workers/         # Web Workers
│   │   │   │   └── propagator.worker.ts # SGP4 軌道計算與座標轉換
│   │   │   ├── store/           # Zustand 狀態管理 (圖層開關、選中目標、時間倍率)
│   │   │   ├── components/      # React HUD 介面元件
│   │   │   │   ├── TopBar.tsx           # UTC 時鐘、FPS、連線狀態
│   │   │   │   ├── LayerPanel.tsx       # 左側圖層開關與濾鏡
│   │   │   │   ├── Inspector.tsx        # 右側選中目標遙測詳情面板
│   │   │   │   └── TimeScrubber.tsx     # 底部時間軸與快轉控制
│   │   │   └── utils/           # 數學公式、經緯度轉換、太陽位置計算
│   │   └── vite.config.ts
│   │
│   └── server/                  # 後端資料代理與推播服務
│       ├── src/
│       │   ├── index.ts         # Fastify 伺服器與 WebSocket 入口
│       │   ├── collectors/      # 各外部資料源抓取器
│       │   │   ├── celestrak.ts # TLE 抓取與本地檔案快取
│       │   │   ├── opensky.ts   # 航班定時輪詢與配額保護
│       │   │   ├── aisstream.ts # 船舶 WebSocket 客戶端
│       │   │   └── usgs.ts      # 全球地震資料抓取
│       │   ├── cache/           # 記憶體狀態管理與過期清理
│       │   └── protocol/        # 二進位序列化編碼器
│       └── tsconfig.json
│
└── packages/
    └── shared/                  # 前後端共用的 TypeScript 型別與二進位協議常數
        └── src/
            ├── types.ts
            └── binaryProtocol.ts
```

---

## 5. 真實公開資料源與串接規範

| 圖層類型 | 推薦免費資料源 | 更新頻率 | 實作與限流注意事項 |
| :--- | :--- | :--- | :--- |
| **人造衛星** | **CelesTrak** (`celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=tle`) | 每 2 ~ 4 小時 | 嚴禁前端直連！後端抓取後存成快取檔，避免 IP 被封鎖。 |
| **即時航班** | **OpenSky Network** / **adsb.lol** | 每 10 秒 | OpenSky 免費配額有限，建議初期先限定查詢區域（如東亞/歐洲）或降低輪詢頻率，並內建錄製好的假資料供開發測試。 |
| **即時海運** | **AISStream.io** (需免費註冊 API Key) | 即時 WS 串流 | 後端維持單一 WS 連線，將收到的船隻寫入 Map，每 5 秒打包一次快照推給前端；超過 15 分鐘無更新則剔除。 |
| **全球地震** | **USGS Earthquake API** (`all_day.geojson`) | 每 5 分鐘 | 完全免費免金鑰，直接解析震央經緯度與規模 $M$，於地表繪製動態擴散圓環。 |
| **海底電纜** | **TeleGeography** (GitHub `submarine-cable-map`) | 靜態檔案 | 預先下載 GeoJSON 放進 `public/data/`，轉換為 3D 球面曲線 `LineSegments` 一次繪製。 |
| **地球貼圖** | **NASA Visible Earth** (Blue Marble / Black Marble) | 靜態資產 | 建議將貼圖壓縮為 4K 或 8K 的 `.webp` 格式以兼顧畫質與載入速度。 |

---

## 6. 核心演算法、數學模型與渲染細節

### 6.1 地理座標轉 Three.js 三維座標（關鍵避坑）
Three.js 預設採用 **Y 軸朝上** 的右手座標系。假設地球半徑為 $R$（例如在場景中設 $R = 100$），某目標的緯度為 $\phi$（弧度，北正南負）、經度為 $\lambda$（弧度，東正西負）、海拔高度為 $h$（換算為場景單位），轉換公式如下：

$$r = R + h$$
$$x = -r \cdot \cos(\phi) \cdot \cos(\lambda)$$
$$y = r \cdot \sin(\phi)$$
$$z = r \cdot \cos(\phi) \cdot \sin(\lambda)$$

*(註：實際實作時需依所選地球貼圖的本初子午線 UV 偏移量微調 $\lambda$ 的正負號或加上 $\pi$，建議用「台北 $(25.03^\circ\text{N}, 121.56^\circ\text{E})$」與「倫敦 $(51.50^\circ\text{N}, 0^\circ)$」放兩個紅點驗證對齊。)*

### 6.2 衛星軌道計算（SGP4 與 ECI → ECEF）
1. 在 `propagator.worker.ts` 中，使用 `satellite.js` 的 `twoline2satrec(line1, line2)` 初始化每顆衛星。
2. 給定模擬時間 $t$，呼叫 `propagate(satrec, t)` 取得 **ECI（地心慣性座標系）** 位置向量 $(x_{\text{eci}}, y_{\text{eci}}, z_{\text{eci}})$。
3. 計算該時間點的格林威治恆星時 $\text{GMST} = \text{gstime}(t)$，呼叫 `eciToGeodetic(positionEci, gmst)` 轉為精準的經緯度與高度 $(\phi, \lambda, h)$，再套用 6.1 節公式轉為 Three.js 座標。
4. 將所有衛星的 $(x, y, z)$ 依序寫入預先配置好的 `Float32Array`，透過 `postMessage(buffer, [buffer])` 零拷貝（Transferable）傳回主執行緒更新 GPU Buffer。

### 6.3 航班與船舶平滑移動（緩衝插值）
為解決外部 API 每 10 秒才更新一次導致的瞬移問題，前端採用 **Buffered Interpolation**：
* 每個目標在前端保存兩個狀態快照：$P_{\text{prev}}$（時間 $t_0$）與 $P_{\text{curr}}$（時間 $t_1$）。
* 渲染畫面刻意延遲一個更新週期，根據當前進度比例 $\alpha = \frac{t_{\text{now}} - t_1}{t_1 - t_0} \in [0, 1]$，在球面上進行向量插值（SLERP 或線性插值後重新正規化至半徑 $r$），並同步計算切線方向以調整飛機／船隻機頭朝向。

### 6.4 電影級地球日夜與大氣 Shader
* **太陽方向計算**：依據當前 UTC 時間計算太陽直射點（Subsolar Point）的經緯度，轉成單位方向向量 $\vec{L}$ 傳入 Shader Uniform `uSunDirection`。
* **日夜混合**：在 Fragment Shader 中計算表面法向量 $\vec{N}$ 與 $\vec{L}$ 的點積 $d = \vec{N} \cdot \vec{L}$。使用 `smoothstep(-0.15, 0.15, d)` 在白天貼圖與夜間城市燈火貼圖之間做出柔和的晨昏過渡帶，並在交界處疊加微弱的橘紅色大氣散射光。
* **大氣外圈**：在地球外部建立一顆半徑約 $1.025R$ 的球體，設定 `side: THREE.BackSide` 與 `blending: THREE.AdditiveBlending`，利用視角向量 $\vec{V}$ 與法向量 $\vec{N}$ 計算菲涅爾項：

$$I_{\text{glow}} = \left(1.0 - \max(\vec{N} \cdot \vec{V}, 0.0)\right)^p$$

其中指數 $p$（通常設為 $3.0 \sim 4.5$）控制大氣層邊緣發光的銳利度。

### 6.5 二進位 WebSocket 傳輸協議設計
不要用 JSON 傳送數千台飛機的即時座標。改用固定長度的 `Float32Array` 封包：
* 每個動態目標佔用 **6 個 Float32（24 Bytes）**：`[entityId, lat, lon, alt, heading, speed]`。
* 傳送 5,000 台飛機僅需 $5,000 \times 24 = 120\text{ KB}$（壓縮後更小），解碼時間不到 1 毫秒。
* 靜態中繼資料（如航班呼號、機型、航空公司）則在首次出現或點擊檢視時才透過 REST API 查詢。

---

## 7. 分階段開發里程碑 (Roadmap)

### Phase 0：專案骨架與環境建置（預計 1 ~ 2 天）
- [ ] 初始化 pnpm monorepo（`apps/web`, `apps/server`, `packages/shared`）。
- [ ] 設定 Vite + React + TypeScript + Tailwind CSS。
- [ ] 準備 4K NASA 地球白天、夜間、雲層貼圖放入 `apps/web/public/textures/`。
- [ ] 建立空白 Three.js 場景與 `OrbitControls`，確認 60 FPS 基準畫面。

### Phase 1：純前端「日夜地球與即時衛星系統」（預計 1 ~ 2 週）
> **階段目標**：不依賴後端，直接完成可展示、極具震撼力的第一版原型。
- [ ] 實作 `Earth.ts` 與自訂 GLSL Shader（日夜晨昏線、夜間燈火、大氣光暈、緩慢自轉雲層）。
- [ ] 實作經緯度轉 3D 座標工具，放上幾個知名城市座標點驗證精準度。
- [ ] 下載一份靜態 CelesTrak 活躍衛星 TLE 檔，建立 `propagator.worker.ts` 跑 SGP4 推演。
- [ ] 用 `Points` 或 `InstancedMesh` 在單一 Draw Call 內渲染 10,000+ 顆即時衛星。
- [ ] 實作射線偵測（Raycasting）或螢幕空間距離查詢：點擊任一顆衛星（如 ISS），繪製未來 90 分鐘的 3D 軌道預測線，並在右側 HUD 顯示名稱、NORAD ID、高度與速度。
- [ ] 製作底部時間軸控制條（支援暫停、1x 即時、10x / 100x / 1000x 快轉）。

### Phase 2：後端資料代理與動態空域／海運（預計 2 週）
> **階段目標**：讓地球真正「活起來」，接入即時航班與海運船隻。
- [ ] 建置 `apps/server`（Fastify + WebSocket）。
- [ ] 實作 CelesTrak 定時自動更新排程（每 3 小時更新快取），取代前端靜態 TLE。
- [ ] 串接 OpenSky / adsb.lol 航班資料與 AISStream.io 船舶串流，實作記憶體狀態表與過期清理。
- [ ] 實作二進位 `Float32Array` 封包編解碼與 WebSocket 定期推播。
- [ ] 前端實作 `FlightLayer.ts` 與 `ShipLayer.ts`，使用 `InstancedMesh` 配合緩衝插值達成絲滑移動。
- [ ] 加入「錄製與回放模式（Replay Mode）」：後端可將 5 分鐘真實封包存成檔案，當外部免費 API 額度用完或離線展示時無縫切換。

### Phase 3：進階圖層與戰情室互動體驗（預計 2 週）
> **階段目標**：補齊所有讓體驗者驚豔的互動細節與科幻質感。
- [ ] 疊加 TeleGeography 海底光纖電纜圖層（3D 球面發光細線）。
- [ ] 串接 USGS 全球地震資料，在震央繪製隨時間擴散淡出的 3D 衝擊波圓環。
- [ ] 實作 **鏡頭鎖定跟拍（Lock-on Camera）**：點擊任意衛星或飛機後按下 `LOCK`，攝影機平滑飛過去並以第三人稱跟隨目標繞地飛行。
- [ ] 實作 **空間雷達查詢（Spatial Radar）**：在地表按住快捷鍵點擊，畫出半徑 500 公里的掃描圓圈，即時列出圈內所有飛機、船隻與正飛越上空的衛星。
- [ ] 完善左側圖層過濾器（例如：只看 Starlink 衛星、只看高度 10,000 公尺以上航班、搜尋特定航班呼號）。

### Phase 4：效能調校、視覺打磨與上線部署（預計 1 週）
- [ ] 導入後期處理（Post-processing）微幅 Bloom 泛光，強化軌道線與夜間燈火的科技感。
- [ ] 實作效能監控與自動降級（偵測到低階裝置或手機時自動降低貼圖解析度與關閉 Bloom）。
- [ ] 撰寫 Dockerfile 與部署設定（前端可免費部署於 Vercel / Cloudflare Pages，後端部署於 Fly.io / Railway / 自有 VPS）。
- [ ] 錄製 30 秒高畫質 Demo 影片與撰寫精美的 `README.md`。

---

## 8. 效能預算與風險控管

| 風險項目 | 潛在影響 | 應對策略 |
| :--- | :--- | :--- |
| **外部免費 API 限流或斷線** | 展示時畫面空無一物 | 後端一律實作本地快取與 **Mock/Replay 降級模式**，確保任何時候打開都有完整動態。 |
| **大量衛星點擊偵測卡頓** | 滑鼠移動時主執行緒掉幀 | 不要對 10,000 顆衛星每幀跑 3D Raycast；僅在 `pointerdown` 時進行查詢，或於 Worker 中用空間雜湊加速。 |
| **GPU 記憶體與 Draw Call 過高** | 筆電風扇狂轉或手機閃退 | 嚴格遵守「每種實體類型 1 個 Draw Call」原則（`InstancedMesh` / `Points`），並確保元件卸載時正確呼叫 `.dispose()` 釋放 Geometry 與 Material。 |
| **浮點數精度抖動** | 鏡頭拉得極近時模型微幅閃爍 | 將地球半徑控制在合理尺度（如 $R = 100$），並將 `camera.near` 設為合理值（如 `0.1` 而非 `0.0001`）以保留深度緩衝精度。 |

---

## 9. 第一天開工檢查清單 (Quick Start)

1. 在 `meridian/` 資料夾下執行 `pnpm init` 並建立 `pnpm-workspace.yaml`。
2. 建立 `apps/web`（Vite React TS 範本）並安裝 `three`, `@types/three`, `satellite.js`, `zustand`。
3. 先不用管後端，把目標鎖定在 **「48 小時內在瀏覽器看到一顆會隨真實時間顯示日夜晨昏線、且有大氣層光暈的 3D 地球」**。