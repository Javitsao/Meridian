import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

interface ParsedCopyInstruction {
  lineNumber: number;
  raw: string;
  sources: string[];
  destination: string;
}

function parseDockerfileHostCopies(content: string): ParsedCopyInstruction[] {
  const results: ParsedCopyInstruction[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!/^COPY\s+/i.test(trimmed)) continue;

    // Ignore multi-stage copies (`COPY --from=...`)
    if (/--from=/i.test(trimmed)) continue;

    const rest = trimmed.replace(/^COPY\s+/i, '');
    const tokens = rest.split(/\s+/).filter((t) => !t.startsWith('--'));
    if (tokens.length < 2) continue;

    const destination = tokens[tokens.length - 1]!;
    const sources = tokens.slice(0, -1);
    results.push({
      lineNumber: i + 1,
      raw: trimmed,
      sources,
      destination,
    });
  }

  return results;
}

describe('Phase 4 Deployment Artifacts, Texture Fetch Script & README (AC-18)', () => {
  it('verifies apps/server/Dockerfile & apps/web/Dockerfile exist with valid syntax, existing COPY paths, and workspace scripts', () => {
    const serverDockerfilePath = resolve(REPO_ROOT, 'apps/server/Dockerfile');
    const webDockerfilePath = resolve(REPO_ROOT, 'apps/web/Dockerfile');
    const webNginxConfPath = resolve(REPO_ROOT, 'apps/web/nginx.conf');
    const dockerignorePath = resolve(REPO_ROOT, '.dockerignore');
    const composePath = resolve(REPO_ROOT, 'docker-compose.yml');

    expect(existsSync(serverDockerfilePath)).toBe(true);
    expect(existsSync(webDockerfilePath)).toBe(true);
    expect(existsSync(webNginxConfPath)).toBe(true);
    expect(existsSync(dockerignorePath)).toBe(true);
    expect(existsSync(composePath)).toBe(true);

    const serverDockerfile = readFileSync(serverDockerfilePath, 'utf8');
    const webDockerfile = readFileSync(webDockerfilePath, 'utf8');
    const nginxConf = readFileSync(webNginxConfPath, 'utf8');

    // Verify required multi-stage Docker directives
    for (const [name, content] of [
      ['apps/server/Dockerfile', serverDockerfile],
      ['apps/web/Dockerfile', webDockerfile],
    ] as const) {
      expect(content, `${name} missing FROM`).toMatch(/^FROM\s+/m);
      expect(content, `${name} missing WORKDIR`).toMatch(/^WORKDIR\s+/m);
      expect(content, `${name} missing EXPOSE`).toMatch(/^EXPOSE\s+\d+/m);
      expect(content, `${name} missing HEALTHCHECK`).toMatch(/^HEALTHCHECK\s+/m);
      expect(content, `${name} missing CMD`).toMatch(/^CMD\s+\[/m);

      // Every host-context COPY source must exist in the repository
      const hostCopies = parseDockerfileHostCopies(content);
      expect(hostCopies.length, `${name} should copy workspace files`).toBeGreaterThan(0);
      for (const instruction of hostCopies) {
        for (const src of instruction.sources) {
          const resolvedSrc = resolve(REPO_ROOT, src);
          expect(
            existsSync(resolvedSrc),
            `${name}:${instruction.lineNumber} COPY source "${src}" does not exist at ${resolvedSrc}`,
          ).toBe(true);
        }
      }
    }

    // Verify workspace package filters and runtime entrypoints match actual package.json manifests
    const sharedPkg = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'packages/shared/package.json'), 'utf8'),
    ) as { name: string; scripts: Record<string, string> };
    const serverPkg = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'apps/server/package.json'), 'utf8'),
    ) as { name: string; scripts: Record<string, string> };
    const webPkg = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'apps/web/package.json'), 'utf8'),
    ) as { name: string; scripts: Record<string, string> };

    expect(serverDockerfile).toContain(`--filter ${sharedPkg.name} build`);
    expect(serverDockerfile).toContain(`--filter ${serverPkg.name} build`);
    expect(serverDockerfile).toContain('apps/server/dist/index.js');
    expect(sharedPkg.scripts.build).toBeDefined();
    expect(serverPkg.scripts.build).toBeDefined();

    expect(webDockerfile).toContain(`--filter ${sharedPkg.name} build`);
    expect(webDockerfile).toContain(`--filter ${webPkg.name} build`);
    expect(webDockerfile).toContain('/app/apps/web/dist');
    expect(webPkg.scripts.build).toBeDefined();

    // Nginx proxy forwards both REST /api/ and WebSocket /ws/ cleanly
    expect(nginxConf).toContain('location /api/');
    expect(nginxConf).toContain('location /ws/');
    expect(nginxConf).toContain('proxy_set_header Upgrade $http_upgrade;');
    expect(nginxConf).toContain('${MERIDIAN_API_UPSTREAM}');
  });

  it('verifies scripts/fetch-textures.mjs passes node --check and runs --dry-run / CLI arg parsing offline', async () => {
    const scriptPath = resolve(REPO_ROOT, 'scripts/fetch-textures.mjs');
    expect(existsSync(scriptPath)).toBe(true);

    // 1. Node syntax check (`node --check`)
    execFileSync(process.execPath, ['--check', scriptPath], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
    });

    // 2. --dry-run exits 0 offline and lists all 3 Earth textures + encoder & timeout info
    const dryRunOut = execFileSync(process.execPath, [scriptPath, '--dry-run'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(dryRunOut).toContain('Encoder:');
    expect(dryRunOut).toContain('earth_day_4k.webp');
    expect(dryRunOut).toContain('earth_night_4k.webp');
    expect(dryRunOut).toContain('earth_clouds_4k.webp');

    // 3. Import CLI parser & manifest directly for zero-overhead deterministic flag & UAT boundary checks
    const scriptModule = (await import(pathToFileURL(scriptPath).href)) as {
      TEXTURE_MANIFEST: ReadonlyArray<{ key: string; filename: string; urls: string[] }>;
      MAX_TIMEOUT_MS: number;
      parseCliArgs: (
        argv: string[],
        env?: Record<string, string | undefined>,
      ) => {
        help: boolean;
        dryRun: boolean;
        force: boolean;
        only: Set<string> | null;
        outDir: string;
        timeoutMs: number;
      };
      validateOutDir: (outDir: string) => void;
    };

    expect(scriptModule.TEXTURE_MANIFEST.map((m) => m.key)).toEqual(['day', 'night', 'clouds']);
    expect(scriptModule.parseCliArgs(['--help']).help).toBe(true);
    expect(Array.from(scriptModule.parseCliArgs(['--only', 'day,clouds']).only ?? [])).toEqual([
      'day',
      'clouds',
    ]);
    // Repeated --only flags accumulate instead of overwriting
    expect(
      Array.from(scriptModule.parseCliArgs(['--only', 'day', '--only', 'night']).only ?? []),
    ).toEqual(['day', 'night']);
    expect(() => scriptModule.parseCliArgs(['--invalid-flag'])).toThrow(/Unknown option/);
    expect(() => scriptModule.parseCliArgs(['--only', 'mars'])).toThrow(/Unknown texture key/);

    // Phase 4 UAT hardening: --timeout-ms upper bound prevents 32-bit timer overflow
    expect(scriptModule.MAX_TIMEOUT_MS).toBeLessThanOrEqual(2_147_483_647);
    expect(() => scriptModule.parseCliArgs(['--timeout-ms', '2147483648'])).toThrow(
      /must be between/,
    );
    expect(() => scriptModule.parseCliArgs(['--timeout-ms', '99999999999999999999'])).toThrow(
      /must be between/,
    );

    // Phase 4 UAT hardening: whitespace-only --out-dir rejected and whitespace MERIDIAN_TEXTURE_DIR falls back cleanly
    expect(() => scriptModule.parseCliArgs(['--out-dir', '   '])).toThrow(/non-empty directory/);
    expect(
      scriptModule.parseCliArgs([], { MERIDIAN_TEXTURE_DIR: '   ' }).outDir,
    ).toBe(resolve(REPO_ROOT, 'apps/web/public/textures'));

    // Phase 4 UAT hardening: regular file passed as --out-dir fails with clean error (not raw EEXIST stack)
    const tmp = mkdtempSync(resolve(tmpdir(), 'meridian-fetch-test-'));
    try {
      const regularFile = resolve(tmp, 'not-a-dir');
      writeFileSync(regularFile, 'placeholder', 'utf8');
      expect(() => scriptModule.validateOutDir(regularFile)).toThrow(/exists and is not a directory/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('verifies root README.md accurately documents offline startup, env vars, Dockerfiles, texture script, and ./.agents/verify.sh', () => {
    const readmePath = resolve(REPO_ROOT, 'README.md');
    expect(existsSync(readmePath)).toBe(true);

    const readme = readFileSync(readmePath, 'utf8');

    // Offline startup commands
    expect(readme).toContain('pnpm install');
    expect(readme).toContain('pnpm dev:server');
    expect(readme).toContain('pnpm dev:web');
    expect(readme).toContain('zero external API keys');

    // Canonical verification gate
    expect(readme).toContain('./.agents/verify.sh');

    // Environment variables from apps/server/src/config.ts + deployment/tooling
    for (const envVar of [
      'HOST',
      'PORT',
      'MERIDIAN_MODE',
      'AISSTREAM_API_KEY',
      'OPENSKY_USERNAME',
      'OPENSKY_PASSWORD',
      'OPENSKY_BBOX',
      'FLIGHT_TTL_MS',
      'SHIP_TTL_MS',
      'MERIDIAN_CACHE_DIR',
      'MERIDIAN_CORS_ORIGINS',
      'MERIDIAN_API_UPSTREAM',
      'MERIDIAN_TEXTURE_DIR',
    ]) {
      expect(readme, `README.md should document ${envVar}`).toContain(envVar);
    }

    // Deployment & texture fetch script references
    expect(readme).toContain('apps/server/Dockerfile');
    expect(readme).toContain('apps/web/Dockerfile');
    expect(readme).toContain('scripts/fetch-textures.mjs');
    expect(readme).toContain('docs/SPEC.md');
    expect(readme).toContain('docs/ACCEPTANCE.md');
  });
});
