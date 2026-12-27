import {
  EARTH_RADIUS_KM,
  EARTH_RADIUS_SCENE,
  UV_LON_OFFSET_DEG,
  type OrbitalRegime,
  type SatelliteTelemetry,
} from '@meridian/shared';
import {
  degreesLat,
  degreesLong,
  eciToGeodetic,
  gstime,
  sgp4,
  twoline2satrec,
  type SatRec,
} from 'satellite.js';

const UV_LON_OFFSET_RAD = (UV_LON_OFFSET_DEG * Math.PI) / 180;
const MINUTES_PER_DAY = 1440.0;
const MS_PER_DAY = 86_400_000;
const UNIX_EPOCH_JULIAN_DATE = 2440587.5;

function utcMsToJulianDate(timestampMs: number): number {
  return timestampMs / MS_PER_DAY + UNIX_EPOCH_JULIAN_DATE;
}

export interface SatelliteMeta {
  index: number;
  noradId: number;
  name: string;
  group: string;
}

export interface ParsedSatelliteRecord extends SatelliteMeta {
  line1: string;
  line2: string;
  satrec: SatRec;
}

export interface PropagationOutput {
  positions: Float32Array;
  count: number;
  validCount: number;
}

export interface OrbitTrajectoryOutput {
  points: Float32Array;
  sampleCount: number;
}

export function inferSatelliteGroup(name: string): string {
  const upper = name.toUpperCase();
  if (upper.includes('STARLINK')) return 'STARLINK';
  if (upper.includes('ONEWEB')) return 'ONEWEB';
  if (upper.includes('IRIDIUM')) return 'IRIDIUM';
  if (upper.includes('GPS') || upper.includes('NAVSTAR')) return 'GPS';
  if (upper.includes('GALILEO')) return 'GALILEO';
  if (upper.includes('ISS') || upper.includes('TIANHE') || upper.includes('CSS')) {
    return 'STATIONS';
  }
  if (
    upper.includes('NOAA') ||
    upper.includes('GOES') ||
    upper.includes('HIMAWARI') ||
    upper.includes('TERRA') ||
    upper.includes('AQUA') ||
    upper.includes('LANDSAT') ||
    upper.includes('SENTINEL') ||
    upper.includes('FORMOSAT')
  ) {
    return 'EARTH-OBS';
  }
  if (upper.includes('GEO')) return 'GEO';
  return 'ACTIVE';
}

export function classifyOrbitalRegime(altKm: number): OrbitalRegime {
  if (altKm < 2000) return 'LEO';
  if (altKm < 35000) return 'MEO';
  if (altKm <= 36500) return 'GEO';
  return 'HEO';
}

/**
 * Parse a standard 3-line (Name + Line 1 + Line 2) or 2-line TLE dataset into
 * pre-compiled SGP4 satrec structures.
 */
export function parseTleCatalog(tleText: string): ParsedSatelliteRecord[] {
  const rawLines = tleText.split(/\r?\n/);
  const lines: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i]?.trim();
    if (trimmed) lines.push(trimmed);
  }

  const records: ParsedSatelliteRecord[] = [];
  let i = 0;
  while (i < lines.length) {
    const current = lines[i]!;
    let name: string;
    let line1: string | undefined;
    let line2: string | undefined;

    if (current.startsWith('1 ') && i + 1 < lines.length && lines[i + 1]!.startsWith('2 ')) {
      line1 = current;
      line2 = lines[i + 1]!;
      name = `SAT-${line1.slice(2, 7).trim()}`;
      i += 2;
    } else if (
      i + 2 < lines.length &&
      lines[i + 1]!.startsWith('1 ') &&
      lines[i + 2]!.startsWith('2 ')
    ) {
      name = current;
      line1 = lines[i + 1]!;
      line2 = lines[i + 2]!;
      i += 3;
    } else {
      i += 1;
      continue;
    }

    const noradId = Number.parseInt(line1.slice(2, 7).trim(), 10);
    if (!Number.isFinite(noradId) || noradId <= 0) continue;

    try {
      const satrec = twoline2satrec(line1, line2);
      if (satrec.error !== 0) continue;

      records.push({
        index: records.length,
        noradId,
        name,
        group: inferSatelliteGroup(name),
        line1,
        line2,
        satrec,
      });
    } catch {
      // Skip malformed TLE records safely.
    }
  }

  return records;
}

/**
 * Batch SGP4 propagation for the entire catalog into a packed Float32Array [x,y,z,...].
 * Hoists Julian Date and GMST calculations outside the per-satellite loop to stay well
 * below the 16 ms desktop / 50 ms CI budget for 10,000+ satellites.
 */
export function propagateCatalog(
  records: readonly ParsedSatelliteRecord[],
  timestampMs: number,
  outBuffer?: Float32Array,
): PropagationOutput {
  const count = records.length;
  const positions =
    outBuffer && outBuffer.length >= count * 3 ? outBuffer : new Float32Array(count * 3);

  const date = new Date(timestampMs);
  const gmst = gstime(date);
  const julianDate = utcMsToJulianDate(timestampMs);
  const invEarthRadiusKm = 1 / EARTH_RADIUS_KM;

  let validCount = 0;
  for (let i = 0; i < count; i++) {
    const rec = records[i]!.satrec;
    const minutesSinceEpoch = (julianDate - rec.jdsatepoch) * MINUTES_PER_DAY;
    const pv = sgp4(rec, minutesSinceEpoch);
    const posEci = pv.position;
    const offset = i * 3;

    if (!posEci || typeof posEci === 'boolean') {
      positions[offset] = Number.NaN;
      positions[offset + 1] = Number.NaN;
      positions[offset + 2] = Number.NaN;
      continue;
    }

    const gd = eciToGeodetic(posEci, gmst);
    const latRad = gd.latitude;
    const lonRad = gd.longitude + UV_LON_OFFSET_RAD;
    const heightKm = gd.height;

    if (!Number.isFinite(latRad) || !Number.isFinite(lonRad) || !Number.isFinite(heightKm)) {
      positions[offset] = Number.NaN;
      positions[offset + 1] = Number.NaN;
      positions[offset + 2] = Number.NaN;
      continue;
    }

    const radius = EARTH_RADIUS_SCENE * (1 + heightKm * invEarthRadiusKm);
    const cosLat = Math.cos(latRad);
    positions[offset] = -radius * cosLat * Math.cos(lonRad);
    positions[offset + 1] = radius * Math.sin(latRad);
    positions[offset + 2] = radius * cosLat * Math.sin(lonRad);
    validCount += 1;
  }

  return { positions, count, validCount };
}

/**
 * Compute detailed real-time telemetry (geodetic position, altitude, orbital speed)
 * for a single satellite at the requested UTC timestamp.
 */
export function computeSatelliteTelemetry(
  record: ParsedSatelliteRecord,
  timestampMs: number,
): SatelliteTelemetry | null {
  const date = new Date(timestampMs);
  const gmst = gstime(date);
  const julianDate = utcMsToJulianDate(timestampMs);
  const minutesSinceEpoch = (julianDate - record.satrec.jdsatepoch) * MINUTES_PER_DAY;
  const pv = sgp4(record.satrec, minutesSinceEpoch);

  if (
    !pv.position ||
    typeof pv.position === 'boolean' ||
    !pv.velocity ||
    typeof pv.velocity === 'boolean'
  ) {
    return null;
  }

  const gd = eciToGeodetic(pv.position, gmst);
  const lat = degreesLat(gd.latitude);
  const lon = degreesLong(gd.longitude);
  const altKm = gd.height;
  const velocityKmS = Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z);

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    !Number.isFinite(altKm) ||
    !Number.isFinite(velocityKmS)
  ) {
    return null;
  }

  const inclinationDeg =
    Number.isFinite(record.satrec.inclo) ? (record.satrec.inclo * 180) / Math.PI : undefined;
  const periodMin =
    Number.isFinite(record.satrec.no) && record.satrec.no > 0
      ? (2 * Math.PI) / record.satrec.no
      : undefined;

  return {
    noradId: record.noradId,
    name: record.name,
    group: record.group,
    regime: classifyOrbitalRegime(altKm),
    lat,
    lon,
    altKm,
    velocityKmS,
    inclinationDeg,
    periodMin,
    timestampMs,
  };
}

/**
 * Predict a satellite's future 3D orbital curve over `durationMin` minutes
 * (default 90 minutes, 180 samples) in Three.js Cartesian coordinates.
 */
export function computeOrbitTrajectory(
  record: ParsedSatelliteRecord,
  startTimeMs: number,
  durationMin = 90,
  steps = 180,
): OrbitTrajectoryOutput {
  const safeSteps = Math.max(2, Math.floor(steps));
  const points = new Float32Array(safeSteps * 3);
  const totalDurationMs = durationMin * 60_000;
  const stepMs = totalDurationMs / (safeSteps - 1);
  const invEarthRadiusKm = 1 / EARTH_RADIUS_KM;

  let sampleCount = 0;
  for (let i = 0; i < safeSteps; i++) {
    const tMs = startTimeMs + i * stepMs;
    const date = new Date(tMs);
    const gmst = gstime(date);
    const julianDate = utcMsToJulianDate(tMs);
    const minutesSinceEpoch = (julianDate - record.satrec.jdsatepoch) * MINUTES_PER_DAY;
    const pv = sgp4(record.satrec, minutesSinceEpoch);

    if (!pv.position || typeof pv.position === 'boolean') continue;
    const gd = eciToGeodetic(pv.position, gmst);
    const latRad = gd.latitude;
    const lonRad = gd.longitude + UV_LON_OFFSET_RAD;
    const heightKm = gd.height;

    if (!Number.isFinite(latRad) || !Number.isFinite(lonRad) || !Number.isFinite(heightKm)) {
      continue;
    }

    const radius = EARTH_RADIUS_SCENE * (1 + heightKm * invEarthRadiusKm);
    const cosLat = Math.cos(latRad);
    const offset = sampleCount * 3;
    points[offset] = -radius * cosLat * Math.cos(lonRad);
    points[offset + 1] = radius * Math.sin(latRad);
    points[offset + 2] = radius * cosLat * Math.sin(lonRad);
    sampleCount += 1;
  }

  return {
    points: sampleCount === safeSteps ? points : points.slice(0, sampleCount * 3),
    sampleCount,
  };
}
