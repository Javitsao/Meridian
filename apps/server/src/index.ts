import { inspectEnvConfig, loadConfig } from './config.js';
import { buildServer } from './server.js';

function printServerHelp(): void {
  const lines = [
    'Meridian Telemetry Proxy Server (@meridian/server)',
    '',
    'Usage:',
    '  pnpm dev:server',
    '  node apps/server/dist/index.js [--help]',
    '',
    'Configuration (via environment variables):',
    '  HOST                 Bind interface (default: 127.0.0.1)',
    '  PORT                 TCP port 0..65535 (default: 3001)',
    '  MERIDIAN_MODE        replay (default) | live | hybrid | auto',
    '  OPENWATERS_API_KEY   Optional Open Waters AIS personal token (free anonymous tier works with no key)',
    '  AISSTREAM_API_KEY    Optional AISStream WebSocket API key for extra live ship AIS',
    '  OPENSKY_USERNAME     Optional OpenSky username for higher ADS-B quota',
    '  OPENSKY_PASSWORD     Optional OpenSky password',
    '  OPENSKY_BBOX         Optional ADS-B bounding box "lamin,lomin,lamax,lomax" (warns & uses global feed if invalid)',
    '  MERIDIAN_CACHE_DIR   Optional directory for TLE cache & historical Replay recordings',
    '  MERIDIAN_CORS_ORIGINS  Comma-separated extra allowed http/https origins',
    '',
    'Advanced Tuning (optional):',
    '  FLIGHT_TTL_MS                     Flight cache TTL in ms (default: 60000)',
    '  SHIP_TTL_MS                       Ship cache TTL in ms (default: 900000)',
    '  CELESTRAK_MIN_INTERVAL_MS         Min CelesTrak poll interval in ms (default: 7200000)',
    '  OPENSKY_MIN_INTERVAL_MS           Min OpenSky poll interval in ms (default: 10000)',
    '  OPENWATERS_MIN_INTERVAL_MS        Min Open Waters AIS poll interval in ms (default: 4000)',
    '  USGS_MIN_INTERVAL_MS              Min USGS poll interval in ms (default: 300000)',
    '  FLIGHT_BROADCAST_INTERVAL_MS      WS flight broadcast cadence in ms (default: 10000)',
    '  SHIP_BROADCAST_INTERVAL_MS        WS ship broadcast cadence in ms (default: 5000)',
    '  MERIDIAN_HISTORY_MAX_DURATION_MS  Rolling live history retention in ms (default: 21600000 = 6h)',
    '',
    'HTTP & WebSocket Endpoints:',
    '  GET  /                               Service discovery & endpoint index',
    '  GET  /api/health                     Health status, active mode & entity counts',
    '  GET  /api/satellites/tle             Active TLE catalog (text/plain, supports ETag/304)',
    '  GET  /api/earthquakes                USGS earthquakes (optional ?at=<epochMs|ISO>&windowHours=24)',
    '  GET  /api/entities/index             Active flight/ship IDs & callsigns',
    '  GET  /api/entities/:layer/:id        Entity metadata (flights|ships, optional ?includeHistory=true)',
    '  GET  /api/entities/:layer/:id/track  Entity recorded/replay trajectory waypoints',
    '  GET  /api/cables/:id                 TeleGeography submarine cable metadata (cached)',
    '  GET  /api/history/status             Recorded historical telemetry time range & frame counts',
    '  GET  /api/history/snapshot           Historical snapshot (?at=<epochMs|ISO>&maxDriftMs=300000&includeIndex=true)',
    '  GET  /api/replay/status              Replay recorder/player status & effective streamSource',
    '  POST /api/replay/mode                Switch mode { "mode": "replay"|"hybrid"|"live", "enableUpstream"?: boolean }',
    '  WS   /ws/telemetry                   Binary telemetry stream (flights & ships)',
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function formatListenError(err: unknown, host: string, port: number): string {
  const code = (err as { code?: string } | null)?.code;
  const rawMessage = err instanceof Error ? err.message : String(err);
  if (code === 'EADDRINUSE') {
    return (
      `Error: Port ${port} is already in use on ${host}.\n` +
      `Stop the process using port ${port} or pick another port, e.g.: PORT=${port === 65535 ? 3002 : port + 1} pnpm dev:server`
    );
  }
  if (code === 'EACCES') {
    return (
      `Error: Permission denied binding ${host}:${port}.\n` +
      'Choose an unprivileged port (>= 1024), e.g.: PORT=3001 pnpm dev:server'
    );
  }
  if (code === 'ENOTFOUND' || code === 'EADDRNOTAVAIL') {
    return (
      `Error: Cannot bind to host "${host}" (${code}).\n` +
      'Use a valid local bind address such as HOST=127.0.0.1 or HOST=0.0.0.0.'
    );
  }
  return `Error: Failed to start Meridian server on ${host}:${port}: ${rawMessage}`;
}

async function main(): Promise<void> {
  const cliArgs = process.argv.slice(2);
  if (cliArgs.includes('-h') || cliArgs.includes('--help')) {
    printServerHelp();
    process.exit(0);
  }
  if (cliArgs.length > 0) {
    process.stderr.write(
      `Error: Unknown CLI argument "${cliArgs[0]}". Configure @meridian/server via environment variables (run with --help to see options).\n`,
    );
    process.exit(1);
  }

  const diagnostics = inspectEnvConfig(process.env);
  const fatalDiag = diagnostics.find((d) => d.fatal);
  if (fatalDiag) {
    process.stderr.write(`Error: ${fatalDiag.message}\n`);
    process.exit(1);
  }

  const config = loadConfig();
  const app = await buildServer({ config, logger: true });

  for (const warn of diagnostics) {
    app.log.warn({ envVar: warn.envVar, value: warn.value }, warn.message);
  }

  if (
    (config.mode === 'live' || config.mode === 'hybrid') &&
    !config.aisStreamApiKey &&
    !config.openWatersApiKey &&
    !(config.openSkyUsername && config.openSkyPassword)
  ) {
    app.log.info(
      { mode: config.mode },
      'Running live public feeds with zero API keys (CelesTrak, USGS, OpenSky public, Open Waters anonymous AIS). Optional credentials raise rate limits.',
    );
  }

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });

  try {
    const address = await app.listen({ host: config.host, port: config.port });
    app.log.info(
      {
        mode: config.mode,
        upstreamEnabled: config.mode === 'live' || config.mode === 'hybrid',
        healthUrl: `${address}/api/health`,
      },
      'Meridian telemetry server ready',
    );
  } catch (err) {
    process.stderr.write(`${formatListenError(err, config.host, config.port)}\n`);
    await app.close().catch(() => {});
    process.exit(1);
  }
}

void main();
