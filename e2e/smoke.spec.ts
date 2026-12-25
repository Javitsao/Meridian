import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = resolve(process.cwd(), 'e2e-screenshots');
const PHASE1_SCREENSHOT = resolve(SCREENSHOT_DIR, 'phase-1.png');

test.describe('Meridian Phase 1 browser smoke test', () => {
  test('renders WebGL Day/Night Earth, propagates satellites via worker, responds to TimeScrubber, and captures phase-1.png', async ({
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

    // 1. Verify backend health proxy is live alongside frontend preview
    const healthRes = await request.get('/api/health');
    expect(healthRes.status()).toBe(200);
    const healthJson = (await healthRes.json()) as { status: string; mode: string };
    expect(healthJson.status).toBe('ok');

    // 2. Load the Meridian web app and confirm WebGL canvas mounts with non-zero dimensions
    await page.goto('/', { waitUntil: 'networkidle' });

    const canvas = page.locator('[data-testid="meridian-canvas-host"] canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(200);
    expect(box!.height).toBeGreaterThan(200);

    // 3. Confirm propagator.worker parses the bundled 2,500-satellite catalog with zero errors
    await expect(page.getByTestId('topbar-sat-count')).toContainText('SAT: 2,500');
    await expect(page.getByTestId('topbar-tle-source')).toContainText(/bundled/i);

    // 4. Inspect ISS (25544) to exercise worker orbit prediction (90 min / 180 pts) + Inspector HUD
    await page.getByTestId('quick-select-25544').click();
    await expect(page.getByTestId('inspector-name')).toContainText('ISS (ZARYA)');
    await expect(page.getByTestId('inspector-norad-id')).toHaveText('25544');
    await expect(page.getByTestId('inspector-altitude')).toContainText('km');
    await expect(page.getByTestId('inspector-velocity')).toContainText('km/s');
    await expect(page.getByTestId('inspector-orbit-status')).toContainText('+90 MIN (180 PTS)');

    // Allow a couple of animation frames so WebGL renders Earth + atmosphere + ISS orbit
    await page.evaluate(
      () =>
        new Promise<void>((done) => {
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
        }),
    );

    // 5. Verify composited WebGL canvas pixels are neither all-black nor uniform void background (#020617)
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
      // Stride by 4 pixels for fast deterministic scan across entire canvas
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
          // Background void is #020617 (rgb 2, 6, 23); globe/atmosphere/satellites differ substantially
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

    // Capture full HUD + WebGL Earth + ISS orbit screenshot
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: PHASE1_SCREENSHOT });

    // 6. Exercise TimeScrubber controls (1000x -> Pause -> LIVE) and verify TopBar reacts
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

    // 7. Strict zero-error assertions across console, uncaught page errors, and network requests
    expect(consoleErrors, `Unexpected console.error: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(pageErrors, `Unexpected pageerror: ${pageErrors.join('; ')}`).toEqual([]);
    expect(failedResponses, `Unexpected HTTP 4xx/5xx: ${failedResponses.join('; ')}`).toEqual([]);
    expect(failedRequests, `Unexpected failed requests: ${failedRequests.join('; ')}`).toEqual([]);
  });
});
