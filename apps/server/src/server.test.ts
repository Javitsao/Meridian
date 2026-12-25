import type { HealthResponse } from '@meridian/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from './config.js';
import { buildServer } from './server.js';

describe('Meridian server baseline & config validation (AC-03)', () => {
  let app: FastifyInstance | null = null;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
  });

  it('responds 200 OK on GET /api/health and GET / with zero external credentials', async () => {
    app = await buildServer();
    const res = await app.inject({
      method: 'GET',
      url: '/api/health',
    });

    expect(res.statusCode).toBe(200);
    const body = res.json<HealthResponse>();
    expect(body.status).toBe('ok');
    expect(body.mode).toBe('replay');
    expect(typeof body.uptimeSec).toBe('number');
    expect(body.counts).toEqual({
      satellites: 0,
      flights: 0,
      ships: 0,
      earthquakes: 0,
    });

    const rootRes = await app.inject({ method: 'GET', url: '/' });
    expect(rootRes.statusCode).toBe(200);
    expect(rootRes.json<{ service: string; health: string }>()).toMatchObject({
      service: 'meridian-server',
      health: '/api/health',
    });
  });

  it('sanitizes env config and buildServer overrides against blank HOST, invalid modes, hex ports, and null args', async () => {
    expect(loadConfig({ HOST: '', PORT: '0', MERIDIAN_MODE: 'LIVE' })).toEqual({
      host: '127.0.0.1',
      port: 0,
      mode: 'live',
    });
    expect(loadConfig({ HOST: '   ', PORT: '0x1F90', MERIDIAN_MODE: 'auto' })).toEqual({
      host: '127.0.0.1',
      port: 3001,
      mode: 'replay',
    });
    expect(loadConfig(null).host).toBe('127.0.0.1');

    // buildServer must sanitize invalid mode overrides so /api/health never violates ServerMode contract
    app = await buildServer({
      config: { host: '   ', port: -1, mode: 'INVALID' as unknown as 'replay' },
    });
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json<HealthResponse>().mode).toBe('replay');

    await app.close();
    app = await buildServer(null);
    expect((await app.inject('/api/health')).statusCode).toBe(200);
  });
});
