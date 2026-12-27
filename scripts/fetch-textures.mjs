#!/usr/bin/env node
/**
 * On-demand 4K NASA Visible Earth / Black Marble texture downloader for Meridian.
 *
 * Downloads high-resolution equirectangular Earth textures into
 * `apps/web/public/textures/` without bloating Git history. When downloaded
 * textures are absent, Meridian automatically renders with built-in procedural
 * Earth textures (`Earth.ts` + `proceduralTextures.ts`).
 *
 * Usage:
 *   node scripts/fetch-textures.mjs [options]
 *   pnpm fetch:textures -- --dry-run
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_OUT_DIR = resolve(REPO_ROOT, 'apps/web/public/textures');
const DEFAULT_TIMEOUT_MS = 30_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 600_000;
const MIN_VALID_IMAGE_BYTES = 1_024;

export const TEXTURE_MANIFEST = Object.freeze([
  {
    key: 'day',
    filename: 'earth_day_4k.webp',
    fallbackExt: '.jpg',
    description: 'NASA Visible Earth Blue Marble Next Generation (Day Albedo)',
    attribution: 'NASA Visible Earth (Public Domain)',
    urls: [
      'https://eoimages.gsfc.nasa.gov/images/imagerecords/73000/73909/world.topo.bathy.200412.3x5400x2700.jpg',
      'https://cdn.jsdelivr.net/npm/three-globe/example/img/earth-blue-marble.jpg',
      'https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/textures/planets/earth_atmos_2048.jpg',
    ],
  },
  {
    key: 'night',
    filename: 'earth_night_4k.webp',
    fallbackExt: '.jpg',
    description: 'NASA Earth Observatory Black Marble (Night City Lights)',
    attribution: 'NASA Earth Observatory (Public Domain)',
    urls: [
      'https://eoimages.gsfc.nasa.gov/images/imagerecords/144000/144898/BlackMarble_2016_01deg.jpg',
      'https://eoimages.gsfc.nasa.gov/images/imagerecords/79000/79765/dnb_land_ocean_ice.2012.3600x1800.jpg',
      'https://cdn.jsdelivr.net/npm/three-globe/example/img/earth-night.jpg',
    ],
  },
  {
    key: 'clouds',
    filename: 'earth_clouds_4k.webp',
    fallbackExt: '.png',
    description: 'NASA Visible Earth Global Cloud Cover',
    attribution: 'NASA Visible Earth (Public Domain)',
    urls: [
      'https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/textures/planets/earth_clouds_1024.png',
      'https://cdn.jsdelivr.net/gh/mrdoob/three.js@dev/examples/textures/planets/earth_clouds_1024.png',
      'https://eoimages.gsfc.nasa.gov/images/imagerecords/57000/57747/cloud_combined_2048.jpg',
    ],
  },
]);

const VALID_KEYS = new Set(TEXTURE_MANIFEST.map((item) => item.key));

function printHelp() {
  const lines = [
    'Meridian Earth Texture Fetcher (NASA Visible Earth / Black Marble)',
    '',
    'Usage:',
    '  node scripts/fetch-textures.mjs [options]',
    '  pnpm fetch:textures [-- options]',
    '',
    'Options:',
    '  -h, --help             Show this help message and exit',
    '  --dry-run, --list      Print target texture files & URLs without network access',
    '  --force                Re-download even if destination texture already exists',
    '  --only <keys>          Comma-separated subset: day, night, clouds (default: all)',
    '  --out-dir <dir>        Output directory (default: apps/web/public/textures)',
    '  --timeout-ms <ms>      Per-request HTTP timeout in ms (1000..600000, default: 30000)',
    '',
    'Environment Variables:',
    '  MERIDIAN_TEXTURE_DIR   Optional default output directory override',
    '',
    'Notes:',
    '  - If `cwebp` or `ffmpeg` is installed, downloaded JPEG/PNG images are transcoded',
    '    to 4K `.webp` files (earth_day_4k.webp, earth_night_4k.webp, earth_clouds_4k.webp).',
    '  - Otherwise, native `.jpg`/`.png` textures are saved and auto-detected by Vite.',
    '  - Meridian works 100% offline using built-in procedural Earth textures if you skip this script.',
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

export function parseCliArgs(argv, env = process.env) {
  const envDir = typeof env.MERIDIAN_TEXTURE_DIR === 'string' ? env.MERIDIAN_TEXTURE_DIR.trim() : '';
  const options = {
    help: false,
    dryRun: false,
    force: false,
    only: null,
    outDir: envDir.length > 0 ? resolve(process.cwd(), envDir) : DEFAULT_OUT_DIR,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;

    if (arg === '-h' || arg === '--help') {
      options.help = true;
    } else if (arg === '--dry-run' || arg === '--list') {
      options.dryRun = true;
    } else if (arg === '--force') {
      options.force = true;
    } else if (arg === '--only' || arg.startsWith('--only=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (!value || value.trim().length === 0 || value.startsWith('-')) {
        throw new Error('Option --only requires a comma-separated list of keys (day,night,clouds).');
      }
      const parsedKeys = value
        .split(',')
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean);
      if (parsedKeys.length === 0) {
        throw new Error('Option --only requires at least one key: day, night, or clouds.');
      }
      for (const k of parsedKeys) {
        if (!VALID_KEYS.has(k)) {
          throw new Error(`Unknown texture key "${k}". Valid keys: day, night, clouds.`);
        }
      }
      if (!options.only) {
        options.only = new Set();
      }
      for (const k of parsedKeys) {
        options.only.add(k);
      }
    } else if (arg === '--out-dir' || arg.startsWith('--out-dir=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (!trimmed || trimmed.startsWith('-')) {
        throw new Error('Option --out-dir requires a non-empty directory path.');
      }
      options.outDir = resolve(process.cwd(), trimmed);
    } else if (arg === '--timeout-ms' || arg.startsWith('--timeout-ms=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (!value || !/^\d+$/.test(value.trim())) {
        throw new Error('Option --timeout-ms requires a positive integer (milliseconds).');
      }
      const parsed = Number.parseInt(value.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < MIN_TIMEOUT_MS || parsed > MAX_TIMEOUT_MS) {
        throw new Error(
          `Option --timeout-ms must be between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} ms.`,
        );
      }
      options.timeoutMs = parsed;
    } else {
      throw new Error(`Unknown option "${arg}". Run with --help to see supported options.`);
    }
  }

  return options;
}

export function validateOutDir(outDir) {
  if (existsSync(outDir)) {
    const stats = statSync(outDir);
    if (!stats.isDirectory()) {
      throw new Error(`Output path "${outDir}" exists and is not a directory.`);
    }
  }
}

function hasBinary(cmd) {
  try {
    execFileSync(cmd, ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function detectWebpEncoder() {
  if (hasBinary('cwebp')) return 'cwebp';
  if (hasBinary('ffmpeg')) return 'ffmpeg';
  return null;
}

function transcodeToWebp(encoder, inputPath, outputPath) {
  if (encoder === 'cwebp') {
    execFileSync('cwebp', ['-q', '86', '-resize', '4096', '2048', inputPath, '-o', outputPath], {
      stdio: 'ignore',
    });
    return true;
  }
  if (encoder === 'ffmpeg') {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-i',
        inputPath,
        '-vf',
        'scale=4096:2048',
        '-c:v',
        'libwebp',
        '-quality',
        '86',
        outputPath,
      ],
      { stdio: 'ignore' },
    );
    return true;
  }
  return false;
}

function findExistingTexture(outDir, asset) {
  const base = asset.filename.replace(/\.[^.]+$/, '');
  for (const ext of ['.webp', '.jpg', '.png']) {
    const candidate = resolve(outDir, `${base}${ext}`);
    if (existsSync(candidate) && statSync(candidate).size >= MIN_VALID_IMAGE_BYTES) {
      return candidate;
    }
  }
  return null;
}

async function downloadWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Meridian-TextureFetcher/1.0 (https://github.com/meridian)',
      },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes.byteLength < MIN_VALID_IMAGE_BYTES) {
      throw new Error(`Downloaded payload too small (${bytes.byteLength} bytes)`);
    }
    return {
      bytes,
      contentType: response.headers.get('content-type') ?? '',
    };
  } finally {
    clearTimeout(timer);
  }
}

function inferExtension(url, contentType, fallbackExt) {
  const lowerType = contentType.toLowerCase();
  if (lowerType.includes('image/webp')) return '.webp';
  if (lowerType.includes('image/png')) return '.png';
  if (lowerType.includes('image/jpeg') || lowerType.includes('image/jpg')) return '.jpg';
  const urlExt = extname(new URL(url).pathname).toLowerCase();
  if (urlExt === '.webp' || urlExt === '.png' || urlExt === '.jpg' || urlExt === '.jpeg') {
    return urlExt === '.jpeg' ? '.jpg' : urlExt;
  }
  return fallbackExt;
}

async function fetchAsset(asset, options, encoder) {
  const existing = findExistingTexture(options.outDir, asset);
  if (existing && !options.force) {
    process.stdout.write(`[skip] ${asset.key.padEnd(6)} already exists at ${existing}\n`);
    return { key: asset.key, status: 'skipped', path: existing };
  }

  let lastError = null;
  for (const url of asset.urls) {
    try {
      process.stdout.write(`[fetch] ${asset.key.padEnd(6)} <- ${url}\n`);
      const { bytes, contentType } = await downloadWithTimeout(url, options.timeoutMs);
      const srcExt = inferExtension(url, contentType, asset.fallbackExt);
      const webpTarget = resolve(options.outDir, asset.filename);
      const rawTmpPath = resolve(options.outDir, `.${asset.key}.download${srcExt}.tmp`);

      writeFileSync(rawTmpPath, bytes);

      try {
        if (srcExt === '.webp') {
          renameSync(rawTmpPath, webpTarget);
          process.stdout.write(
            `[ok]    ${asset.key.padEnd(6)} -> ${webpTarget} (${Math.round(bytes.byteLength / 1024)} KiB)\n`,
          );
          return { key: asset.key, status: 'downloaded', path: webpTarget };
        }

        if (encoder) {
          const webpTmp = resolve(options.outDir, `.${asset.key}.encoded.webp.tmp`);
          try {
            transcodeToWebp(encoder, rawTmpPath, webpTmp);
            renameSync(webpTmp, webpTarget);
            rmSync(rawTmpPath, { force: true });
            const outSize = statSync(webpTarget).size;
            process.stdout.write(
              `[ok]    ${asset.key.padEnd(6)} -> ${webpTarget} (${Math.round(outSize / 1024)} KiB via ${encoder})\n`,
            );
            return { key: asset.key, status: 'downloaded', path: webpTarget };
          } catch {
            rmSync(webpTmp, { force: true });
          }
        }

        const nativeTarget = resolve(
          options.outDir,
          asset.filename.replace(/\.webp$/, srcExt),
        );
        renameSync(rawTmpPath, nativeTarget);
        process.stdout.write(
          `[ok]    ${asset.key.padEnd(6)} -> ${nativeTarget} (${Math.round(bytes.byteLength / 1024)} KiB; install cwebp or ffmpeg for .webp transcoding)\n`,
        );
        return { key: asset.key, status: 'downloaded', path: nativeTarget };
      } finally {
        rmSync(rawTmpPath, { force: true });
      }
    } catch (err) {
      lastError = err;
      const baseReason = err instanceof Error ? err.message : String(err);
      const cause = err && typeof err === 'object' ? err.cause : undefined;
      const causeCode = cause && typeof cause === 'object' ? cause.code || cause.message : undefined;
      const reason = causeCode ? `${baseReason} (${causeCode})` : baseReason;
      process.stderr.write(`[warn]  ${asset.key.padEnd(6)} failed from ${url}: ${reason}\n`);
    }
  }

  return {
    key: asset.key,
    status: 'failed',
    error: lastError instanceof Error ? lastError.message : String(lastError),
  };
}

async function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\n`);
    process.exit(1);
  }

  if (options.help) {
    printHelp();
    process.exit(0);
  }

  try {
    validateOutDir(options.outDir);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\n`);
    process.exit(1);
  }

  const selected = TEXTURE_MANIFEST.filter(
    (item) => !options.only || options.only.has(item.key),
  );
  const encoder = detectWebpEncoder();

  if (options.dryRun) {
    const encoderSummary = encoder
      ? `${encoder} (will transcode to 4096x2048 .webp)`
      : 'none (will save native .jpg/.png; install cwebp or ffmpeg for .webp)';
    process.stdout.write(
      `Meridian Texture Manifest (output: ${options.outDir})\n` +
        `Encoder: ${encoderSummary} | Timeout: ${options.timeoutMs} ms\n`,
    );
    for (const item of selected) {
      const existing = findExistingTexture(options.outDir, item);
      const targetName = encoder
        ? item.filename
        : item.filename.replace(/\.webp$/, item.fallbackExt);
      const status = existing
        ? options.force
          ? `EXISTS (would re-download with --force: ${existing})`
          : `EXISTS (${existing})`
        : 'MISSING (procedural fallback active)';
      const mirrorNote =
        item.urls.length > 1 ? ` (+${item.urls.length - 1} fallback mirrors)` : '';
      process.stdout.write(
        `- ${item.key.padEnd(6)} | ${targetName.padEnd(21)} | ${status}\n` +
          `  desc: ${item.description}\n` +
          `  src:  ${item.urls[0]}${mirrorNote}\n`,
      );
    }
    process.exit(0);
  }

  try {
    mkdirSync(options.outDir, { recursive: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: Unable to create output directory "${options.outDir}": ${message}\n`);
    process.exit(1);
  }
  const results = [];

  for (const item of selected) {
    results.push(await fetchAsset(item, options, encoder));
  }

  const failed = results.filter((r) => r.status === 'failed');
  if (failed.length > 0) {
    process.stderr.write(
      `\nFailed to download ${failed.length}/${results.length} texture(s). ` +
        'Meridian remains fully usable offline using built-in procedural Earth textures.\n',
    );
    process.exit(1);
  }

  process.stdout.write('\nAll requested Earth textures are ready.\n');
}

const isEntrypoint =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  void main();
}
