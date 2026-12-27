import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = resolve(process.cwd(), 'e2e-screenshots');
const PHASE4_SCREENSHOT = resolve(SCREENSHOT_DIR, 'phase-4.png');

test.describe('Meridian Phase 1–4 full-stack browser & telemetry proxy E2E smoke test', () => {
  test('serves telemetry proxy, renders Earth + all layers + Selective Bloom/Quality controls, exercises LayerPanel, Lock-On Camera & 500 km Spatial Radar, and captures phase-4.png', async ({
    page,
    request,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedResponses: string[] = [];
    const failedRequests: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        failedResponses.push(`${res.status()} ${res.url()}`);
      }
    });
    page.on('requestfailed', (req) => {
      failedRequests.push(`${req.failure()?.errorText ?? 'FAILED'} ${req.url()}`);
    });

    // 1. Verify backend REST endpoints via Vite proxy
    const healthRes = await request.get('/api/health');
    expect(healthRes.status()).toBe(200);
    const healthJson = (await healthRes.json()) as {
      status: string;
      mode: string;
      counts: { satellites: number; flights: number; ships: number; earthquakes: number };
    };
    expect(healthJson.status).toBe('ok');
    expect(healthJson.mode).toBe('replay');
    expect(healthJson.counts.satellites).toBeGreaterThanOrEqual(2500);
    expect(healthJson.counts.flights).toBeGreaterThan(0);
    expect(healthJson.counts.ships).toBeGreaterThan(0);
    expect(healthJson.counts.earthquakes).toBeGreaterThan(0);

    const tleRes = await request.get('/api/satellites/tle');
    expect(tleRes.status()).toBe(200);
    expect(tleRes.headers()['x-meridian-source']).toMatch(/^(live|cache|fallback)$/);
    expect(await tleRes.text()).toContain('25544');

    const eqRes = await request.get('/api/earthquakes');
    expect(eqRes.status()).toBe(200);
    const eqJson = (await eqRes.json()) as { source: string; events: unknown[] };
    expect(eqJson.events.length).toBeGreaterThan(0);

    const indexRes = await request.get('/api/entities/index');
    expect(indexRes.status()).toBe(200);
    const indexJson = (await indexRes.json()) as {
      flights: Array<{ entityId: number; callsign: string }>;
      ships: Array<{ entityId: number; callsign: string }>;
    };
    expect(indexJson.flights.length).toBeGreaterThan(0);
    expect(indexJson.ships.length).toBeGreaterThan(0);

    const shipMetaRes = await request.get('/api/entities/ships/987654321');
    expect(shipMetaRes.status()).toBe(200);
    const shipMeta = (await shipMetaRes.json()) as { id: number; entityId: number; layer: string };
    expect(shipMeta.id).toBe(987_654_321);
    expect(shipMeta.layer).toBe('ships');

    const replayStatusRes = await request.get('/api/replay/status');
    expect(replayStatusRes.status()).toBe(200);
    const replayStatus = (await replayStatusRes.json()) as { mode: string; frameCount: number };
    expect(replayStatus.mode).toBe('replay');
    expect(replayStatus.frameCount).toBeGreaterThan(0);

    const toLiveRes = await request.post('/api/replay/mode', { data: { mode: 'live' } });
    expect(toLiveRes.status()).toBe(200);
    expect(((await toLiveRes.json()) as { mode: string }).mode).toBe('live');

    const toReplayRes = await request.post('/api/replay/mode', { data: { mode: 'replay' } });
    expect(toReplayRes.status()).toBe(200);
    expect(((await toReplayRes.json()) as { mode: string }).mode).toBe('replay');

    const badUpstreamRes = await request.post('/api/replay/mode', {
      data: { mode: 'hybrid', enableUpstream: 'invalid' },
    });
    expect(badUpstreamRes.status()).toBe(400);

    // 2. Load Meridian web app and confirm WebGL canvas mounts cleanly
    await page.goto('/', { waitUntil: 'networkidle' });

    const canvas = page.locator('[data-testid="meridian-canvas-host"] canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(200);
    expect(box!.height).toBeGreaterThan(200);

    // 3. Confirm SGP4 satellites, binary WebSocket FLIGHTS & SHIPS, and Phase 3 StaticLayers arrive
    await expect(page.getByTestId('topbar-sat-count')).toContainText('SAT: 2,500');
    await expect(page.getByTestId('topbar-tle-source')).toContainText(/(fallback|cache|live|bundled)/i);
    await expect(page.getByTestId('topbar-link-status')).toContainText(/replay/i);
    await expect(page.getByTestId('topbar-flight-count')).toContainText(/FLT: [1-9]/);
    await expect(page.getByTestId('topbar-ship-count')).toContainText(/SHP: [1-9]/);

    // 4. Phase 3 LayerPanel: 6 layer toggles, Starlink group, Flight >= 10,000 m, and search (AC-13, AC-16)
    await expect(page.getByTestId('meridian-layer-panel')).toBeVisible();
    await expect(page.getByTestId('layer-count-cables')).toHaveText(/^(?:[5-9]\d{2}|[1-9],\d{3})$/);
    await expect(page.getByTestId('layer-count-earthquakes')).toHaveText('10');

    await page.getByTestId('layer-toggle-clouds').click();
    await expect(page.getByTestId('layer-count-clouds')).toHaveText('OFF');
    await page.getByTestId('layer-toggle-clouds').click();
    await expect(page.getByTestId('layer-count-clouds')).toHaveText('ON');

    await page.getByTestId('filter-sat-group-STARLINK').click();
    await expect(page.getByTestId('layer-count-satellites')).toContainText('1,800/2,500');

    await page.getByTestId('filter-flight-alt-10000').click();
    await expect(page.getByTestId('layer-count-flights')).toContainText('/320');

    await page.getByTestId('filter-reset-btn').click();
    await expect(page.getByTestId('layer-count-satellites')).toHaveText('2,500');

    // Switch basemap to Offline Globe before Lock-On swoop so offline CI guarantees 0 external tile fetches
    await expect(page.getByTestId('meridian-basemap-section')).toBeVisible();
    await page.getByTestId('map-style-globe').click();
    await expect(page.getByTestId('map-style-globe')).toHaveAttribute('aria-pressed', 'true');

    // Search a bundled flight and verify the upgraded EICAS Altitude & Speed Profile chart renders cleanly
    await page.getByTestId('filter-search-input').fill('EVA');
    const firstFlightMatch = page.locator('[data-testid^="search-match-flights-"]').first();
    await expect(firstFlightMatch).toBeVisible();
    await firstFlightMatch.click();
    await expect(page.getByTestId('inspector-altitude-profile-panel')).toBeVisible();
    await expect(page.getByTestId('inspector-altitude-sparkline')).toBeVisible();

    // Search ISS by NORAD ID 25544 and select from results (auto-clears search filter so globe stays populated)
    await page.getByTestId('filter-search-input').fill('25544');
    await expect(page.getByTestId('search-match-satellite-25544')).toBeVisible();
    await page.getByTestId('search-match-satellite-25544').click();
    await expect(page.getByTestId('filter-search-input')).toHaveValue('');

    // 5. Inspector + Phase 3 Lock-On Camera Tracking + Escape unlock (AC-07, AC-14)
    await expect(page.getByTestId('inspector-name')).toContainText('ISS (ZARYA)');
    await expect(page.getByTestId('inspector-norad-id')).toHaveText('25544');
    await expect(page.getByTestId('inspector-altitude')).toContainText('km');
    await expect(page.getByTestId('inspector-velocity')).toContainText('km/s');
    await expect(page.getByTestId('inspector-orbit-status')).toContainText('+90 MIN (180 PTS)');

    await page.getByTestId('inspector-lock-btn').click();
    await expect(page.getByTestId('inspector-lock-btn')).toHaveText('UNLOCK');
    await expect(page.getByTestId('inspector-lock-status')).toHaveText('CAM LOCKED');

    await page.evaluate(
      () =>
        new Promise<void>((done) => {
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
        }),
    );

    // Escape cleanly unlocks camera and restores free OrbitControls
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('inspector-lock-btn')).toHaveText('LOCK');
    await expect(page.getByTestId('inspector-lock-status')).toHaveCount(0);

    // 6. Phase 3 Spatial Radar 500 km Surface Query via Taipei preset (AC-15)
    await page.getByTestId('radar-preset-taipei').click();
    await expect(page.getByTestId('radar-radius')).toHaveText('R 500 km');
    await expect(page.getByTestId('radar-center-coords')).toContainText('25.03°N');
    await expect(page.getByTestId('radar-tab-all')).toContainText(/ALL [1-9]/);

    // 7. Phase 4 Selective Bloom & Render Quality controls (AC-17)
    // Explicitly select HIGH to showcase Selective Bloom cleanly even under SwiftShader software WebGL
    await expect(page.getByTestId('meridian-quality-section')).toBeVisible();
    await page.getByTestId('quality-mode-high').click();
    await expect(page.getByTestId('topbar-quality-tier')).toContainText(/GFX: HIGH/i);
    await expect(page.getByTestId('quality-bloom-status')).toHaveText('BLOOM ON');
    await expect(page.getByTestId('quality-dpr-cap')).toHaveText('DPR <= 2.00x');

    // Allow WebGL frames to render Selective Bloom + cables + earthquake ripples + 500 km radar ring + ISS orbit
    await page.evaluate(
      () =>
        new Promise<void>((done) => {
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
        }),
    );

    // 8. Verify composited WebGL canvas pixels are non-blank and non-uniform void background
    const canvasPng = await canvas.screenshot();
    const pixelStats = await page.evaluate(async (pngBytes: number[]) => {
      const blob = new Blob([new Uint8Array(pngBytes)], { type: 'image/png' });
      const bitmap = await createImageBitmap(blob);
      const offscreen = document.createElement('canvas');
      offscreen.width = bitmap.width;
      offscreen.height = bitmap.height;
      const ctx = offscreen.getContext('2d');
      if (!ctx) {
        return { sampled: 0, nonBlack: 0, nonBackground: 0 };
      }
      ctx.drawImage(bitmap, 0, 0);
      const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      bitmap.close();

      let sampled = 0;
      let nonBlack = 0;
      let nonBackground = 0;
      for (let y = 0; y < height; y += 4) {
        for (let x = 0; x < width; x += 4) {
          const i = (y * width + x) * 4;
          const r = data[i]!;
          const g = data[i + 1]!;
          const b = data[i + 2]!;
          sampled += 1;
          if (r > 5 || g > 5 || b > 5) {
            nonBlack += 1;
          }
          if (Math.abs(r - 2) + Math.abs(g - 6) + Math.abs(b - 23) > 30) {
            nonBackground += 1;
          }
        }
      }
      return { sampled, nonBlack, nonBackground };
    }, Array.from(canvasPng));

    expect(pixelStats.sampled).toBeGreaterThan(0);
    expect(pixelStats.nonBlack).toBeGreaterThan(500);
    expect(pixelStats.nonBackground).toBeGreaterThan(500);

    // Capture full Phase 4 HUD + WebGL Earth screenshot (Selective Bloom, cables, earthquakes, radar ring, HUD)
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: PHASE4_SCREENSHOT });

    // Exercise MED (Bloom OFF, DPR <= 1.25x), LOW (DPR <= 1.00x), and AUTO quality toggles
    await page.getByTestId('quality-mode-medium').click();
    await expect(page.getByTestId('quality-bloom-status')).toHaveText('BLOOM OFF');
    await expect(page.getByTestId('quality-dpr-cap')).toHaveText('DPR <= 1.25x');
    await page.evaluate(
      () =>
        new Promise<void>((done) => {
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
        }),
    );

    await page.getByTestId('quality-mode-low').click();
    await expect(page.getByTestId('quality-bloom-status')).toHaveText('BLOOM OFF');
    await expect(page.getByTestId('quality-dpr-cap')).toHaveText('DPR <= 1.00x');

    await page.getByTestId('quality-mode-auto').click();
    await expect(page.getByTestId('quality-mode-auto')).toHaveAttribute('aria-pressed', 'true');

    await page.getByTestId('radar-clear-btn').click();
    await expect(page.getByTestId('radar-preset-taipei')).toBeVisible();

    // 8b. Exercise Earth Daylight toggle and multi-language switcher (en -> zh-TW -> en)
    await page.getByTestId('lighting-mode-daylight').click();
    await expect(page.getByTestId('lighting-mode-daylight')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('lighting-mode-daynight').click();
    await expect(page.getByTestId('lighting-mode-daynight')).toHaveAttribute('aria-pressed', 'true');

    await page.getByTestId('topbar-locale-select').selectOption('zh-TW');
    await expect(page.getByTestId('meridian-layer-panel')).toContainText('圖層與篩選');
    await page.getByTestId('topbar-locale-select').selectOption('en');
    await expect(page.getByTestId('meridian-layer-panel')).toContainText('LAYERS & FILTERS');

    // 9. Exercise TimeScrubber controls (1000x -> Pause -> LIVE)
    const topBarMode = page.getByTestId('topbar-sim-mode');
    const topBarClock = page.getByTestId('topbar-utc-clock');

    const clockBeforeFastForward = await topBarClock.innerText();
    await page.getByTestId('time-scale-1000').click();
    await expect(topBarMode).toHaveText('SIM 1000x');
    await expect(topBarClock).not.toHaveText(clockBeforeFastForward);

    await page.getByTestId('time-pause-btn').click();
    await expect(topBarMode).toHaveText('PAUSED');
    const clockWhenPaused = await topBarClock.innerText();
    await page.waitForTimeout(450);
    await expect(topBarClock).toHaveText(clockWhenPaused);

    await page.getByTestId('time-live-btn').click();
    await expect(topBarMode).toHaveText('LIVE');

    // 10. Strict zero-error assertions across console, uncaught page errors, and network requests
    expect(consoleErrors, `Unexpected console.error: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(pageErrors, `Unexpected pageerror: ${pageErrors.join('; ')}`).toEqual([]);
    expect(failedResponses, `Unexpected HTTP 4xx/5xx: ${failedResponses.join('; ')}`).toEqual([]);
    expect(failedRequests, `Unexpected failed requests: ${failedRequests.join('; ')}`).toEqual([]);
  });
});
