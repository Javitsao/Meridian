import type { HealthResponse } from '@meridian/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from './server.js';

describe('Meridian server baseline (AC-03)', () => {
  let app: FastifyInstance | null = null;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
  });

  it('responds 200 OK on GET /api/health with zero external credentials', async () => {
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
  });
});
