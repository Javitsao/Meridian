#!/usr/bin/env node
/**
 * Full-stack local development launcher for Meridian (`pnpm dev`).
 *
 * Ensures `@meridian/shared` is compiled, starts `@meridian/server` on
 * `HOST:PORT` (default `127.0.0.1:3001`), waits until `GET /api/health`
 * reports ready, and then launches `@meridian/web` (Vite) with its proxy
 * pointed at the running backend — eliminating startup ECONNREFUSED proxy
 * errors while preserving clean Ctrl+C teardown for both processes.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { isIP } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3001;
const DEFAULT_READY_TIMEOUT_MS = 20_000;
const HEALTH_POLL_INTERVAL_MS = 150;
const PROBE_TIMEOUT_MS = 800;
const PNPM_BIN = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const VALID_HOSTNAME_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

export function normalizeDevHost(raw) {
  if (typeof raw !== 'string') return DEFAULT_HOST;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return DEFAULT_HOST;
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1);
    if (isIP(inner) === 6) return inner;
  }
  return trimmed;
}

export function validateDevHost(raw) {
  if (raw === undefined || raw === null) return DEFAULT_HOST;
  const trimmed = String(raw).trim();
  if (trimmed.length === 0) return DEFAULT_HOST;
  if (trimmed === '*') return '*';

  const unwrapped =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  if (isIP(unwrapped) !== 0) {
    return unwrapped;
  }
  if (
    trimmed.includes('://') ||
    trimmed.includes('/') ||
    trimmed.includes(':') ||
    /\s/.test(trimmed) ||
    !VALID_HOSTNAME_RE.test(trimmed)
  ) {
    throw new Error(
      `Invalid HOST "${trimmed}". Expected an IP address or hostname (e.g. 127.0.0.1, 0.0.0.0, ::1, or localhost).`,
    );
  }
  return trimmed;
}

export function normalizeDevPort(raw) {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1 && raw <= 65535 ? raw : DEFAULT_PORT;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return DEFAULT_PORT;
    const parsed = Number.parseInt(trimmed, 10);
    return parsed >= 1 && parsed <= 65535 ? parsed : DEFAULT_PORT;
  }
  return DEFAULT_PORT;
}

export function validateDevPort(raw) {
  if (raw === undefined || raw === null) return DEFAULT_PORT;
  const trimmed = String(raw).trim();
  if (trimmed.length === 0) return DEFAULT_PORT;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid PORT "${trimmed}". Expected an integer between 1 and 65535.`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (parsed === 0) {
    throw new Error(
      'PORT=0 is not supported by `pnpm dev` because Vite proxy requires a fixed backend port. Use a port in 1..65535 (e.g. PORT=3001).',
    );
  }
  if (parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid PORT "${trimmed}". Expected an integer between 1 and 65535.`);
  }
  return parsed;
}

const VALID_DEV_MODES = new Set(['replay', 'live', 'hybrid', 'auto']);

export function validateDevMode(raw) {
  if (raw === undefined || raw === null) return 'replay';
  const trimmed = String(raw).trim();
  if (trimmed.length === 0) return 'replay';
  const lowered = trimmed.toLowerCase();
  if (!VALID_DEV_MODES.has(lowered)) {
    throw new Error(
      `Invalid MERIDIAN_MODE "${trimmed}". Expected one of: replay | live | hybrid | auto.`,
    );
  }
  return lowered;
}

export function resolveProbeHost(host) {
  const normalized = normalizeDevHost(host);
  if (
    normalized === '0.0.0.0' ||
    normalized === '::' ||
    normalized === '[::]' ||
    normalized === '*'
  ) {
    return '127.0.0.1';
  }
  if (isIP(normalized) === 6) {
    return `[${normalized}]`;
  }
  return normalized;
}

export function resolveApiUpstream(env = process.env) {
  const host = normalizeDevHost(env.HOST);
  const port = normalizeDevPort(env.PORT);
  const probeHost = resolveProbeHost(host);
  return {
    host,
    port,
    probeHost,
    httpUrl: `http://${probeHost}:${port}`,
    wsUrl: `ws://${probeHost}:${port}`,
  };
}

export function parseDevArgs(argv) {
  const sepIndex = argv.indexOf('--');
  const devArgs = sepIndex >= 0 ? argv.slice(0, sepIndex) : [...argv];
  const webArgs = sepIndex >= 0 ? argv.slice(sepIndex + 1) : [];

  if (devArgs.includes('-h') || devArgs.includes('--help')) {
    return { help: true, webArgs: [] };
  }

  if (devArgs.length > 0) {
    const first = devArgs[0];
    if (first === '--mode' || first.startsWith('--mode=')) {
      throw new Error(
        `Unknown option "${first}". Set telemetry mode via MERIDIAN_MODE (e.g. MERIDIAN_MODE=hybrid pnpm dev), or pass Vite flags after "--".`,
      );
    }
    if (first === '--port' || first.startsWith('--port=') || first === '--host' || first.startsWith('--host=')) {
      throw new Error(
        `Unknown option "${first}". Use PORT/HOST env vars for the backend, or pass Vite flags after "--" (e.g. pnpm dev -- ${devArgs.join(' ')}).`,
      );
    }
    throw new Error(
      `Unknown option "${first}". Run with --help to see usage, or pass Vite flags after "--" (e.g. pnpm dev -- --port 5174).`,
    );
  }

  return { help: false, webArgs };
}

function printHelp() {
  const lines = [
    'Meridian Full-Stack Development Launcher',
    '',
    'Usage:',
    '  pnpm dev [-- <vite-args>]',
    '  node scripts/dev.mjs [-- <vite-args>]',
    '',
    'Behavior:',
    '  1. Builds @meridian/shared so @meridian/server resolves workspace exports.',
    '  2. Starts @meridian/server (default http://127.0.0.1:3001, replay mode offline).',
    '     Reuses an already-running Meridian backend on the same HOST/PORT.',
    '  3. Waits for GET /api/health to respond 200 OK before starting Vite (@meridian/web).',
    '     Automatically points Vite /api and /ws proxies to http://<HOST>:<PORT>.',
    '  4. Stops both processes cleanly on Ctrl+C (SIGINT/SIGTERM).',
    '',
    'Examples:',
    '  pnpm dev                                Start offline Replay backend + Vite frontend',
    '  MERIDIAN_MODE=hybrid pnpm dev           Start live/hybrid feeds + Vite frontend',
    '  PORT=3002 pnpm dev                      Use custom backend port (proxy auto-updates)',
    '  pnpm dev -- --port 5174 --host          Forward custom flags directly to Vite',
    '',
    'Standalone scripts:',
    '  pnpm dev:server   Start backend telemetry proxy only',
    '  pnpm dev:web      Start frontend Vite dev server only (offline fallback mode)',
    '',
    'Environment Variables:',
    '  HOST              Backend bind interface (default: 127.0.0.1)',
    '  PORT              Backend port 1..65535 (default: 3001)',
    '  MERIDIAN_MODE     replay (default) | live | hybrid | auto',
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

async function fetchJsonDirect(url, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(body);
        } catch {
          json = null;
        }
        const status = res.statusCode ?? 0;
        resolvePromise({ ok: status >= 200 && status < 300, status, json });
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });
    req.on('error', (err) => {
      rejectPromise(err);
    });
  });
}

async function fetchJsonWithTimeout(url, timeoutMs = PROBE_TIMEOUT_MS, fetchFn) {
  if (!fetchFn) {
    return fetchJsonDirect(url, timeoutMs);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, { signal: controller.signal });
    let json = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    return { ok: response.ok, status: response.status, json };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeBackendStatus(httpUrl, timeoutMs = PROBE_TIMEOUT_MS, fetchFn) {
  try {
    const res = await fetchJsonWithTimeout(`${httpUrl}/`, timeoutMs, fetchFn);
    if (res.ok && res.json && res.json.service === 'meridian-server') {
      return 'meridian';
    }
    return 'busy';
  } catch {
    return 'unreachable';
  }
}

export async function waitForBackendHealth(
  httpUrl,
  {
    timeoutMs = DEFAULT_READY_TIMEOUT_MS,
    pollIntervalMs = HEALTH_POLL_INTERVAL_MS,
    isAborted = () => false,
    fetchFn,
  } = {},
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isAborted()) return false;
    try {
      const res = await fetchJsonWithTimeout(`${httpUrl}/api/health`, PROBE_TIMEOUT_MS, fetchFn);
      if (res.ok && res.json && res.json.status === 'ok') {
        return true;
      }
    } catch {
      // Backend still starting up
    }
    if (isAborted()) return false;
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }
  return false;
}

function terminateChild(child, { detached = false, signal = 'SIGTERM' } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (detached && process.platform !== 'win32' && typeof child.pid === 'number') {
      process.kill(-child.pid, signal);
      return;
    }
  } catch {
    // Fall back to direct child kill if process group already exited
  }
  try {
    child.kill(signal);
  } catch {
    // Ignore ESRCH when child already exited
  }
}

function spawnViteFrontend(webArgs, env) {
  const webDir = resolve(REPO_ROOT, 'apps/web');
  const viteBin = resolve(webDir, 'node_modules/vite/bin/vite.js');
  return existsSync(viteBin)
    ? spawn(process.execPath, [viteBin, ...webArgs], {
        cwd: webDir,
        env,
        stdio: 'inherit',
      })
    : spawn(PNPM_BIN, ['--filter', '@meridian/web', 'dev', ...webArgs], {
        cwd: REPO_ROOT,
        env,
        stdio: 'inherit',
      });
}

async function main() {
  let parsedArgs;
  try {
    parsedArgs = parseDevArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }

  const { help, webArgs } = parsedArgs;
  if (help) {
    printHelp();
    process.exit(0);
  }

  // If the user only asked Vite for --help / --version via `pnpm dev -- --help`, run Vite directly
  if (
    webArgs.length > 0 &&
    (webArgs.includes('--help') || webArgs.includes('-h') || webArgs.includes('--version') || webArgs.includes('-v'))
  ) {
    const viteHelp = spawnViteFrontend(webArgs, process.env);
    viteHelp.once('exit', (code) => process.exit(code ?? 0));
    return;
  }

  let validatedHost;
  let validatedPort;
  let effectiveMode;
  try {
    validatedHost = validateDevHost(process.env.HOST);
    validatedPort = validateDevPort(process.env.PORT);
    effectiveMode = validateDevMode(process.env.MERIDIAN_MODE);
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }

  const upstream = resolveApiUpstream({ HOST: validatedHost, PORT: String(validatedPort) });

  // 1. Ensure @meridian/shared compiled exports are up to date for @meridian/server
  const sharedBuild = spawnSync(PNPM_BIN, ['--filter', '@meridian/shared', 'build'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
  if (sharedBuild.error) {
    process.stderr.write(`[meridian:dev] Failed to run pnpm: ${sharedBuild.error.message}\n`);
    process.exit(1);
  }
  if (sharedBuild.status !== 0) {
    process.exit(sharedBuild.status ?? 1);
  }

  // 2. Check if backend port is free, already serving Meridian, or occupied by another service
  let serverChild = null;
  let webChild = null;
  let shuttingDown = false;
  let serverExitedEarly = false;

  const shutdown = (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;

    terminateChild(webChild, { detached: false, signal: 'SIGTERM' });
    terminateChild(serverChild, { detached: true, signal: 'SIGTERM' });

    const forceTimer = setTimeout(() => {
      terminateChild(webChild, { detached: false, signal: 'SIGKILL' });
      terminateChild(serverChild, { detached: true, signal: 'SIGKILL' });
      process.exit(exitCode);
    }, 3_000);
    forceTimer.unref();

    const waitExit = (child) =>
      new Promise((done) => {
        if (!child || child.exitCode !== null || child.signalCode !== null) {
          done();
          return;
        }
        child.once('exit', () => done());
      });

    void Promise.all([waitExit(webChild), waitExit(serverChild)]).then(() => {
      clearTimeout(forceTimer);
      process.exit(exitCode);
    });
  };

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));

  const existingStatus = await probeBackendStatus(upstream.httpUrl);
  if (existingStatus === 'busy') {
    process.stderr.write(
      `[meridian:dev] Port ${upstream.port} on ${upstream.probeHost} is already in use by another process.\n` +
        `Stop that process or run with a different backend port, e.g.: PORT=${upstream.port === 65535 ? 3002 : upstream.port + 1} pnpm dev\n`,
    );
    process.exit(1);
  }

  if (existingStatus === 'meridian') {
    process.stdout.write(
      `[meridian:dev] Detected running Meridian backend at ${upstream.httpUrl} — reusing it.\n`,
    );
  } else {
    process.stdout.write(
      `[meridian:dev] Starting telemetry backend (@meridian/server, mode=${effectiveMode}) at ${upstream.httpUrl}...\n`,
    );
    const defaultCacheDir = resolve(REPO_ROOT, 'apps/server/.cache');
    serverChild = spawn(PNPM_BIN, ['--filter', '@meridian/server', 'dev'], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        HOST: upstream.host,
        PORT: String(upstream.port),
        MERIDIAN_CACHE_DIR:
          process.env.MERIDIAN_CACHE_DIR !== undefined
            ? process.env.MERIDIAN_CACHE_DIR
            : defaultCacheDir,
      },
      // Detached process group on POSIX (without TTY stdin) prevents SIGTTIN and lets us cleanly
      // terminate the entire `pnpm -> tsx watch -> node` tree on shutdown.
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'inherit', 'inherit'],
    });

    serverChild.once('error', (err) => {
      process.stderr.write(`[meridian:dev] Failed to start backend server: ${err.message}\n`);
      serverExitedEarly = true;
      shutdown(1);
    });

    serverChild.once('exit', (code, signal) => {
      serverExitedEarly = true;
      if (!shuttingDown) {
        const reason = signal ? `signal ${signal}` : `exit code ${code ?? 1}`;
        process.stderr.write(
          `[meridian:dev] Backend server exited unexpectedly (${reason}). Stopping frontend...\n`,
        );
        shutdown(typeof code === 'number' && code !== 0 ? code : 1);
      }
    });

    const ready = await waitForBackendHealth(upstream.httpUrl, {
      isAborted: () => shuttingDown || serverExitedEarly,
    });
    if (shuttingDown || serverExitedEarly) return;
    if (!ready) {
      process.stderr.write(
        `[meridian:dev] Timed out waiting for backend health check at ${upstream.httpUrl}/api/health.\n` +
          `Tip: You can still launch the frontend standalone in offline fallback mode via: pnpm dev:web\n`,
      );
      shutdown(1);
      return;
    }
    process.stdout.write(`[meridian:dev] Backend ready at ${upstream.httpUrl}/api/health\n`);
  }

  // 3. Start Vite frontend directly (avoiding wrapper indirection so SIGTERM/SIGINT cleanly exits Vite)
  const webEnv = {
    ...process.env,
    MERIDIAN_API_UPSTREAM: upstream.httpUrl,
  };
  webChild = spawnViteFrontend(webArgs, webEnv);

  webChild.once('error', (err) => {
    process.stderr.write(`[meridian:dev] Failed to start frontend dev server: ${err.message}\n`);
    shutdown(1);
  });

  webChild.once('exit', (code) => {
    if (!shuttingDown) {
      shutdown(typeof code === 'number' ? code : 0);
    }
  });
}

const isEntrypoint =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  void main();
}
