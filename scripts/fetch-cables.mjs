#!/usr/bin/env node
/**
 * Global Submarine Fiber-Optic Cable Dataset Fetcher for Meridian.
 *
 * Downloads the full TeleGeography Submarine Cable Map GeoJSON dataset
 * (~735 cables, ~0.72 MB) into `apps/web/public/data/submarine_cables.geojson`.
 *
 * Usage:
 *   node scripts/fetch-cables.mjs [options]
 *   pnpm fetch:cables -- --dry-run
 */

import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_OUT_PATH = resolve(REPO_ROOT, 'apps/web/public/data/submarine_cables.geojson');
const DEFAULT_TIMEOUT_MS = 30_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 600_000;

export const CABLE_DATASET_SOURCES = Object.freeze([
  {
    name: 'TeleGeography Submarine Cable Map v3',
    url: 'https://www.submarinecablemap.com/api/v3/cable/cable-geo.json',
    attribution: 'TeleGeography Submarine Cable Map (https://www.submarinecablemap.com)',
  },
]);

function printHelp() {
  const lines = [
    'Meridian Submarine Cables Dataset Fetcher (TeleGeography v3)',
    '',
    'Usage:',
    '  node scripts/fetch-cables.mjs [options]',
    '  pnpm fetch:cables [-- options]',
    '',
    'Options:',
    '  -h, --help             Show this help message and exit',
    '  --dry-run, --list      Print target path & source URL without network access',
    '  --force                Re-download even if destination GeoJSON already exists',
    '  --out <file>           Output GeoJSON file path (default: apps/web/public/data/submarine_cables.geojson)',
    '  --timeout-ms <ms>      HTTP timeout in ms (1000..600000, default: 30000)',
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

export function parseCliArgs(argv) {
  const options = {
    help: false,
    dryRun: false,
    force: false,
    outPath: DEFAULT_OUT_PATH,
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
    } else if (arg === '--out' || arg.startsWith('--out=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (!trimmed || trimmed.startsWith('-')) {
        throw new Error('Option --out requires a non-empty file path.');
      }
      options.outPath = resolve(process.cwd(), trimmed);
    } else if (arg === '--timeout-ms' || arg.startsWith('--timeout-ms=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (!value || !/^[1-9]\d*$/.test(value.trim())) {
        throw new Error('Option --timeout-ms requires a canonical positive integer (milliseconds).');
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

const MIN_VALID_EXISTING_BYTES = 50_000;

function formatByteSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${Math.round(bytes / 1024)} KiB`;
}

export function validateOutPath(outPath) {
  if (existsSync(outPath)) {
    const stat = statSync(outPath);
    if (stat.isDirectory()) {
      throw new Error(`Output path "${outPath}" is a directory; specify a file path instead.`);
    }
  }
  // Verify no existing ancestor component is a non-directory file (avoids raw EEXIST stack traces)
  let cur = dirname(outPath);
  while (cur && cur !== dirname(cur)) {
    if (existsSync(cur)) {
      if (!statSync(cur).isDirectory()) {
        throw new Error(`Parent path "${cur}" exists and is not a directory.`);
      }
      break;
    }
    cur = dirname(cur);
  }
}

export function validateCableGeoJson(payload) {
  if (!payload || typeof payload !== 'object' || payload.type !== 'FeatureCollection') {
    throw new Error('Invalid GeoJSON: expected FeatureCollection.');
  }
  if (!Array.isArray(payload.features) || payload.features.length < 100) {
    throw new Error(
      `Invalid cable dataset: expected >= 100 features, received ${Array.isArray(payload.features) ? payload.features.length : 0}.`,
    );
  }
  return payload.features.length;
}

async function downloadJsonWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Meridian-CableFetcher/1.0',
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    const text = await response.text();
    const parsed = JSON.parse(text);
    const featureCount = validateCableGeoJson(parsed);
    return { text, featureCount };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }

  if (options.help) {
    printHelp();
    process.exit(0);
  }

  try {
    validateOutPath(options.outPath);
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }

  const source = CABLE_DATASET_SOURCES[0];
  const exists = existsSync(options.outPath);
  const existingSize = exists ? statSync(options.outPath).size : 0;
  if (options.dryRun) {
    let statusLine;
    if (!exists) {
      statusLine = 'MISSING (would download)';
    } else if (options.force) {
      statusLine = `EXISTS, ${formatByteSize(existingSize)} (would overwrite due to --force)`;
    } else if (existingSize <= MIN_VALID_EXISTING_BYTES) {
      statusLine = `EXISTS, ${formatByteSize(existingSize)} (below ${Math.round(MIN_VALID_EXISTING_BYTES / 1024)} KiB threshold; would refresh)`;
    } else {
      statusLine = `EXISTS, ${formatByteSize(existingSize)} (would skip; pass --force to refresh)`;
    }
    process.stdout.write(
      `Meridian Submarine Cables Dataset\n` +
        `Output: ${options.outPath}\n` +
        `Status: ${statusLine}\n` +
        `Source: ${source.name} — ${source.url}\n` +
        `Timeout: ${options.timeoutMs} ms\n`,
    );
    process.exit(0);
  }

  if (exists && !options.force && existingSize > MIN_VALID_EXISTING_BYTES) {
    process.stdout.write(
      `[skip] Submarine cable dataset already exists at ${options.outPath} (${formatByteSize(existingSize)}). Use --force to refresh.\n`,
    );
    process.exit(0);
  }

  const outDir = dirname(options.outPath);
  const tmpPath = `${options.outPath}.tmp`;
  try {
    mkdirSync(outDir, { recursive: true });
    process.stdout.write(`[fetch] ${source.name} <- ${source.url}\n`);
    const { text, featureCount } = await downloadJsonWithTimeout(source.url, options.timeoutMs);
    writeFileSync(tmpPath, text, 'utf8');
    renameSync(tmpPath, options.outPath);
    const sizeLabel = formatByteSize(statSync(options.outPath).size);
    process.stdout.write(
      `[ok]    Saved ${featureCount} global submarine cables -> ${options.outPath} (${sizeLabel})\n`,
    );
  } catch (err) {
    rmSync(tmpPath, { force: true });
    process.stderr.write(
      `Error: Failed to fetch submarine cables: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  }
}

const isEntrypoint =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  void main();
}
