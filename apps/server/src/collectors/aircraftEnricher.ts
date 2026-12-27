import {
  estimateFlightSchedule,
  formatAircraftModelDisplay,
  lookupAircraftModelByIcao,
  lookupAirlineByCallsign,
  lookupAirlineByIcao,
  type EntityMetadata,
  type FlightAirportInfo,
  type FlightOperationalStatus,
  type FlightScheduleInfo,
} from '@meridian/shared';
import type { FetchLike } from './types.js';

export const DEFAULT_ADSBDB_AIRCRAFT_URL = 'https://api.adsbdb.com/v0/aircraft';
export const DEFAULT_HEXDB_AIRCRAFT_URL = 'https://hexdb.io/api/v1/aircraft';
export const DEFAULT_AIRLABS_FLIGHT_URL = 'https://airlabs.co/api/v9/flight';
const DEFAULT_MAX_POSITIVE_CACHE = 512;
const DEFAULT_MAX_NEGATIVE_CACHE = 512;
const POSITIVE_TTL_MS = 6 * 60 * 60 * 1000;
const NEGATIVE_404_TTL_MS = 10 * 60 * 1000;
const NEGATIVE_ERR_TTL_MS = 60 * 1000;
const AIRLABS_POSITIVE_TTL_MS = 10 * 60 * 1000;
const AIRLABS_NEGATIVE_404_TTL_MS = 15 * 60 * 1000;
const AIRLABS_NEGATIVE_ERR_TTL_MS = 5 * 60 * 1000;
const AIRLABS_RATE_LIMIT_BACKOFF_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 2_500;
const VALID_CALLSIGN_QUERY_RE = /^[A-Z0-9]{3,8}$/;
const AIRLABS_UTC_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:Z)?$/;
const VALID_FLIGHT_STATUSES = new Set<FlightOperationalStatus>([
  'scheduled',
  'en-route',
  'landed',
  'cancelled',
  'diverted',
]);

export interface FlightEnrichmentFields {
  aircraftType?: string;
  aircraftModel?: string;
  registration?: string;
  airline?: string;
  airlineIcao?: string;
  airlineIata?: string;
  flightNumber?: string;
  originCountry?: string;
  routeOrigin?: FlightAirportInfo;
  routeDestination?: FlightAirportInfo;
  flightSchedule?: FlightScheduleInfo;
}

export interface AirLabsScheduleFields {
  schedule: FlightScheduleInfo;
  originPatch?: FlightAirportInfo;
  destinationPatch?: FlightAirportInfo;
  flightNumber?: string;
  airlineIcao?: string;
  airlineIata?: string;
  airline?: string;
  registration?: string;
  aircraftType?: string;
}

export interface AircraftEnricherOptions {
  enableUpstream?: boolean;
  airlabsApiKey?: string;
  adsbdbBaseUrl?: string;
  hexdbBaseUrl?: string;
  airlabsBaseUrl?: string;
  maxPositiveCache?: number;
  maxNegativeCache?: number;
  timeoutMs?: number;
  fetchFn?: FetchLike;
  now?: () => number;
}

interface CachedEnrichmentEntry {
  fields: FlightEnrichmentFields;
  expiresAtMs: number;
}

interface CachedAirLabsEntry {
  fields: AirLabsScheduleFields;
  expiresAtMs: number;
}

function cleanStr(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 && trimmed.toLowerCase() !== 'n/a' && trimmed.toLowerCase() !== 'unknown'
    ? trimmed
    : undefined;
}

function parseFiniteCoord(val: unknown, min: number, max: number): number | undefined {
  const num = typeof val === 'number' ? val : typeof val === 'string' ? Number.parseFloat(val) : NaN;
  if (!Number.isFinite(num) || num < min || num > max) return undefined;
  return num;
}

function parseFiniteInt(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val);
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = Number.parseFloat(val);
    if (Number.isFinite(parsed)) return Math.round(parsed);
  }
  return undefined;
}

/**
 * Parse AirLabs UTC timestamp string ("YYYY-MM-DD HH:mm" or ISO-8601 UTC) into epoch ms.
 */
export function parseAirLabsUtcMs(raw: unknown): number | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const m = AIRLABS_UTC_RE.exec(trimmed);
  if (m) {
    const year = Number.parseInt(m[1]!, 10);
    const month = Number.parseInt(m[2]!, 10);
    const day = Number.parseInt(m[3]!, 10);
    const hour = Number.parseInt(m[4]!, 10);
    const minute = Number.parseInt(m[5]!, 10);
    const second = m[6] ? Number.parseInt(m[6], 10) : 0;
    const ms = Date.UTC(year, month - 1, day, hour, minute, second);
    const check = new Date(ms);
    if (
      Number.isFinite(ms) &&
      check.getUTCFullYear() === year &&
      check.getUTCMonth() === month - 1 &&
      check.getUTCDate() === day
    ) {
      return ms;
    }
    return undefined;
  }
  if (trimmed.includes('T') && (trimmed.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(trimmed))) {
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function parseAirport(raw: unknown): FlightAirportInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const iata = cleanStr(obj.iata_code);
  const icao = cleanStr(obj.icao_code);
  const city = cleanStr(obj.municipality);
  const name = cleanStr(obj.name);
  const country = cleanStr(obj.country_name);
  const lat = parseFiniteCoord(obj.latitude, -90, 90);
  const lon = parseFiniteCoord(obj.longitude, -180, 180);
  if (!iata && !icao && !city && !name) return undefined;
  return { iata, icao, city, name, country, lat, lon };
}

function mergeAirportInfo(
  base: FlightAirportInfo | undefined,
  patch: FlightAirportInfo | undefined,
): FlightAirportInfo | undefined {
  if (!base && !patch) return undefined;
  if (!base) return patch;
  if (!patch) return base;
  return {
    iata: base.iata ?? patch.iata,
    icao: base.icao ?? patch.icao,
    city: base.city ?? patch.city,
    name: base.name ?? patch.name,
    country: base.country ?? patch.country,
    lat: base.lat ?? patch.lat,
    lon: base.lon ?? patch.lon,
    terminal: patch.terminal ?? base.terminal,
    gate: patch.gate ?? base.gate,
  };
}

export function parseAdsbdbPayload(payload: unknown): FlightEnrichmentFields | null {
  if (!payload || typeof payload !== 'object') return null;
  const resp = (payload as { response?: unknown }).response;
  if (!resp || typeof resp !== 'object') return null;

  const respObj = resp as { aircraft?: unknown; flightroute?: unknown };
  const ac =
    respObj.aircraft && typeof respObj.aircraft === 'object'
      ? (respObj.aircraft as Record<string, unknown>)
      : null;
  const route =
    respObj.flightroute && typeof respObj.flightroute === 'object'
      ? (respObj.flightroute as Record<string, unknown>)
      : null;

  if (!ac && !route) return null;

  const icaoType = cleanStr(ac?.icao_type)?.toUpperCase();
  const rawType = cleanStr(ac?.type);
  const manufacturer = cleanStr(ac?.manufacturer);
  const aircraftModel = formatAircraftModelDisplay(icaoType, rawType, manufacturer);
  const registration = cleanStr(ac?.registration)?.toUpperCase();
  const owner = cleanStr(ac?.registered_owner);
  const ownerFlagIcao = cleanStr(ac?.registered_owner_operator_flag_code)?.toUpperCase();
  const ownerCountry = cleanStr(ac?.registered_owner_country_name);

  const routeAirlineObj =
    route?.airline && typeof route.airline === 'object'
      ? (route.airline as Record<string, unknown>)
      : null;
  const routeAirlineName = cleanStr(routeAirlineObj?.name);
  const routeAirlineIcao = cleanStr(routeAirlineObj?.icao)?.toUpperCase();
  const routeAirlineIata = cleanStr(routeAirlineObj?.iata)?.toUpperCase();
  const flightNumber = cleanStr(route?.callsign_iata)?.toUpperCase();
  const routeOrigin = parseAirport(route?.origin);
  const routeDestination = parseAirport(route?.destination);

  const resolvedIcao = routeAirlineIcao ?? ownerFlagIcao;
  const refAirline = lookupAirlineByIcao(resolvedIcao);
  const airline = routeAirlineName ?? owner ?? refAirline?.en;
  const airlineIata = routeAirlineIata ?? refAirline?.iata;

  const fields: FlightEnrichmentFields = {
    aircraftType: icaoType,
    aircraftModel,
    registration,
    airline,
    airlineIcao: resolvedIcao,
    airlineIata,
    flightNumber,
    originCountry: ownerCountry,
    routeOrigin,
    routeDestination,
  };

  const hasAny = Boolean(
    fields.aircraftType ||
      fields.aircraftModel ||
      fields.registration ||
      fields.airline ||
      fields.routeOrigin ||
      fields.routeDestination,
  );
  return hasAny ? fields : null;
}

export function parseHexdbPayload(payload: unknown): FlightEnrichmentFields | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const icaoType = cleanStr(obj.ICAOTypeCode)?.toUpperCase();
  const rawType = cleanStr(obj.Type);
  const manufacturer = cleanStr(obj.Manufacturer);
  const aircraftModel = formatAircraftModelDisplay(icaoType, rawType, manufacturer);
  const registration = cleanStr(obj.Registration)?.toUpperCase();
  const owner = cleanStr(obj.RegisteredOwners);
  const ownerFlagIcao = cleanStr(obj.OperatorFlagCode)?.toUpperCase();
  const refAirline = lookupAirlineByIcao(ownerFlagIcao);

  const fields: FlightEnrichmentFields = {
    aircraftType: icaoType,
    aircraftModel,
    registration,
    airline: owner ?? refAirline?.en,
    airlineIcao: ownerFlagIcao,
    airlineIata: refAirline?.iata,
  };

  const hasAny = Boolean(
    fields.aircraftType || fields.aircraftModel || fields.registration || fields.airline,
  );
  return hasAny ? fields : null;
}

/**
 * Parse AirLabs `/api/v9/flight` payload into structured official schedule,
 * delay, terminal/gate, and route patches.
 */
export function parseAirLabsFlightPayload(payload: unknown): {
  result: AirLabsScheduleFields | null;
  quotaExceeded: boolean;
} {
  if (!payload || typeof payload !== 'object') {
    return { result: null, quotaExceeded: false };
  }
  const root = payload as { response?: unknown; error?: unknown };
  if (root.error && typeof root.error === 'object') {
    const errCode = cleanStr((root.error as Record<string, unknown>).code)?.toLowerCase() ?? '';
    const quotaExceeded =
      errCode.includes('limit') || errCode.includes('quota') || errCode.includes('expired');
    return { result: null, quotaExceeded };
  }
  const resp =
    root.response && typeof root.response === 'object' && !Array.isArray(root.response)
      ? (root.response as Record<string, unknown>)
      : null;
  if (!resp) return { result: null, quotaExceeded: false };

  const rawStatus = cleanStr(resp.status)?.toLowerCase();
  const status =
    rawStatus && VALID_FLIGHT_STATUSES.has(rawStatus as FlightOperationalStatus)
      ? (rawStatus as FlightOperationalStatus)
      : undefined;

  const departureScheduledMs = parseAirLabsUtcMs(resp.dep_time_utc);
  const departureEstimatedMs = parseAirLabsUtcMs(resp.dep_estimated_utc);
  const departureActualMs = parseAirLabsUtcMs(resp.dep_actual_utc);
  const arrivalScheduledMs = parseAirLabsUtcMs(resp.arr_time_utc);
  const arrivalEstimatedMs = parseAirLabsUtcMs(resp.arr_estimated_utc);
  const arrivalActualMs = parseAirLabsUtcMs(resp.arr_actual_utc);

  const fallbackDelay = parseFiniteInt(resp.delayed);
  const departureDelayMin = parseFiniteInt(resp.dep_delayed) ?? fallbackDelay;
  const arrivalDelayMin = parseFiniteInt(resp.arr_delayed) ?? fallbackDelay;

  const hasScheduleTimes = Boolean(
    departureScheduledMs !== undefined ||
      departureEstimatedMs !== undefined ||
      departureActualMs !== undefined ||
      arrivalScheduledMs !== undefined ||
      arrivalEstimatedMs !== undefined ||
      arrivalActualMs !== undefined ||
      status,
  );
  if (!hasScheduleTimes) return { result: null, quotaExceeded: false };

  const depIata = cleanStr(resp.dep_iata)?.toUpperCase();
  const depIcao = cleanStr(resp.dep_icao)?.toUpperCase();
  const depCity = cleanStr(resp.dep_city);
  const depName = cleanStr(resp.dep_name);
  const depTerminal = cleanStr(resp.dep_terminal);
  const depGate = cleanStr(resp.dep_gate);
  const originPatch: FlightAirportInfo | undefined =
    depIata || depIcao || depCity || depName || depTerminal || depGate
      ? {
          iata: depIata,
          icao: depIcao,
          city: depCity,
          name: depName,
          terminal: depTerminal,
          gate: depGate,
        }
      : undefined;

  const arrIata = cleanStr(resp.arr_iata)?.toUpperCase();
  const arrIcao = cleanStr(resp.arr_icao)?.toUpperCase();
  const arrCity = cleanStr(resp.arr_city);
  const arrName = cleanStr(resp.arr_name);
  const arrTerminal = cleanStr(resp.arr_terminal);
  const arrGate = cleanStr(resp.arr_gate);
  const destinationPatch: FlightAirportInfo | undefined =
    arrIata || arrIcao || arrCity || arrName || arrTerminal || arrGate
      ? {
          iata: arrIata,
          icao: arrIcao,
          city: arrCity,
          name: arrName,
          terminal: arrTerminal,
          gate: arrGate,
        }
      : undefined;

  const airlineIcao = cleanStr(resp.airline_icao)?.toUpperCase();
  const airlineIata = cleanStr(resp.airline_iata)?.toUpperCase();
  const ref = lookupAirlineByIcao(airlineIcao);
  const airline = cleanStr(resp.airline_name) ?? ref?.en;
  const flightNumber = cleanStr(resp.flight_iata)?.toUpperCase();
  const registration = cleanStr(resp.reg_number)?.toUpperCase();
  const aircraftType = cleanStr(resp.aircraft_icao)?.toUpperCase();

  return {
    quotaExceeded: false,
    result: {
      schedule: {
        source: 'airlabs',
        status,
        departureScheduledMs,
        departureEstimatedMs,
        departureActualMs,
        arrivalScheduledMs,
        arrivalEstimatedMs,
        arrivalActualMs,
        departureDelayMin,
        arrivalDelayMin,
      },
      originPatch,
      destinationPatch,
      flightNumber,
      airlineIcao,
      airlineIata: airlineIata ?? ref?.iata,
      airline,
      registration,
      aircraftType,
    },
  };
}

/**
 * Pure zero-I/O enrichment using built-in ICAO airline & aircraft model tables
 * plus great-circle route progress / ETD / ETA when airport coordinates exist.
 * Guaranteed 0ms and 100% deterministic offline.
 */
export function applyOfflineFlightEnrichment(meta: EntityMetadata): EntityMetadata {
  if (meta.layer !== 'flights') return meta;

  const csMatch = lookupAirlineByCallsign(meta.callsign);
  const refByIcao = meta.airlineIcao ? lookupAirlineByIcao(meta.airlineIcao) : null;
  const ref = csMatch?.ref ?? refByIcao;
  const aircraftModel =
    meta.aircraftModel ??
    (meta.aircraftType ? (lookupAircraftModelByIcao(meta.aircraftType) ?? undefined) : undefined);

  const flightSchedule = estimateFlightSchedule({
    lat: meta.lat,
    lon: meta.lon,
    speedMs: meta.speed,
    altM: meta.alt,
    onGround: meta.onGround,
    referenceTimeMs: meta.lastSeenMs,
    origin: meta.routeOrigin,
    destination: meta.routeDestination,
    existingSchedule: meta.flightSchedule,
  });

  return {
    ...meta,
    airline: meta.airline ?? ref?.en,
    airlineIcao: meta.airlineIcao ?? ref?.icao,
    airlineIata: meta.airlineIata ?? ref?.iata,
    flightNumber: meta.flightNumber ?? csMatch?.flightNumber,
    aircraftModel,
    flightSchedule: flightSchedule ?? meta.flightSchedule,
  };
}

function mergeFlightEnrichment(
  base: EntityMetadata,
  enriched: FlightEnrichmentFields | null,
  airlabs: AirLabsScheduleFields | null,
  referenceTimeMs: number,
): EntityMetadata {
  const withOffline = applyOfflineFlightEnrichment(base);
  const resolvedIcao =
    enriched?.airlineIcao ?? airlabs?.airlineIcao ?? withOffline.airlineIcao;
  const ref = lookupAirlineByIcao(resolvedIcao);
  const resolvedAircraftType =
    enriched?.aircraftType ?? airlabs?.aircraftType ?? withOffline.aircraftType;
  const resolvedModel =
    enriched?.aircraftModel ??
    withOffline.aircraftModel ??
    (resolvedAircraftType ? (lookupAircraftModelByIcao(resolvedAircraftType) ?? undefined) : undefined);

  const mergedOrigin = mergeAirportInfo(
    enriched?.routeOrigin ?? withOffline.routeOrigin,
    airlabs?.originPatch,
  );
  const mergedDestination = mergeAirportInfo(
    enriched?.routeDestination ?? withOffline.routeDestination,
    airlabs?.destinationPatch,
  );

  const existingSchedule =
    airlabs?.schedule ?? enriched?.flightSchedule ?? withOffline.flightSchedule;
  const flightSchedule = estimateFlightSchedule({
    lat: withOffline.lat,
    lon: withOffline.lon,
    speedMs: withOffline.speed,
    altM: withOffline.alt,
    onGround: withOffline.onGround,
    referenceTimeMs,
    origin: mergedOrigin,
    destination: mergedDestination,
    existingSchedule,
  });

  return {
    ...withOffline,
    aircraftType: resolvedAircraftType,
    aircraftModel: resolvedModel,
    registration: enriched?.registration ?? airlabs?.registration ?? withOffline.registration,
    airline: enriched?.airline ?? airlabs?.airline ?? withOffline.airline ?? ref?.en,
    airlineIcao: resolvedIcao,
    airlineIata:
      enriched?.airlineIata ?? airlabs?.airlineIata ?? withOffline.airlineIata ?? ref?.iata,
    flightNumber: enriched?.flightNumber ?? airlabs?.flightNumber ?? withOffline.flightNumber,
    originCountry:
      withOffline.originCountry && withOffline.originCountry !== 'Unknown'
        ? withOffline.originCountry
        : (enriched?.originCountry ?? withOffline.originCountry),
    routeOrigin: mergedOrigin,
    routeDestination: mergedDestination,
    flightSchedule: flightSchedule ?? existingSchedule,
  };
}

/**
 * On-demand flight metadata & schedule enricher:
 * - Zero-key primary: ADSBDB (airframe model, tail, airline, route + airport coords) + HexDB fallback
 * - Zero-key kinematics: great-circle route progress, flown/remaining km, estimated departure & arrival (ETD/ETA)
 * - Optional AirLabs (`AIRLABS_API_KEY`): official scheduled/actual departure & arrival times, delays, terminals & gates
 */
export class AircraftEnricher {
  private upstreamEnabled: boolean;
  private readonly airlabsApiKey?: string;
  private readonly adsbdbBaseUrl: string;
  private readonly hexdbBaseUrl: string;
  private readonly airlabsBaseUrl: string;
  private readonly maxPositiveCache: number;
  private readonly maxNegativeCache: number;
  private readonly timeoutMs: number;
  private readonly fetchFn: FetchLike | null;
  private readonly now: () => number;

  private readonly positiveCache = new Map<string, CachedEnrichmentEntry>();
  private readonly negativeCache = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<FlightEnrichmentFields | null>>();

  private readonly airlabsPositiveCache = new Map<string, CachedAirLabsEntry>();
  private readonly airlabsNegativeCache = new Map<string, number>();
  private readonly airlabsInFlight = new Map<string, Promise<AirLabsScheduleFields | null>>();
  private airlabsBackoffUntilMs = 0;

  constructor(options: AircraftEnricherOptions = {}) {
    this.upstreamEnabled = options.enableUpstream ?? false;
    this.airlabsApiKey = options.airlabsApiKey?.trim() || undefined;
    this.adsbdbBaseUrl = (options.adsbdbBaseUrl ?? DEFAULT_ADSBDB_AIRCRAFT_URL).replace(/\/+$/, '');
    this.hexdbBaseUrl = (options.hexdbBaseUrl ?? DEFAULT_HEXDB_AIRCRAFT_URL).replace(/\/+$/, '');
    this.airlabsBaseUrl = (options.airlabsBaseUrl ?? DEFAULT_AIRLABS_FLIGHT_URL).replace(/\/+$/, '');
    this.maxPositiveCache = Math.max(16, options.maxPositiveCache ?? DEFAULT_MAX_POSITIVE_CACHE);
    this.maxNegativeCache = Math.max(16, options.maxNegativeCache ?? DEFAULT_MAX_NEGATIVE_CACHE);
    this.timeoutMs = Math.max(300, options.timeoutMs ?? REQUEST_TIMEOUT_MS);
    this.now = options.now ?? (() => Date.now());
    this.fetchFn =
      options.fetchFn ??
      (typeof globalThis.fetch === 'function' ? (globalThis.fetch as unknown as FetchLike) : null);
  }

  public setUpstreamEnabled(enabled: boolean): void {
    this.upstreamEnabled = enabled;
  }

  public async enrichFlight(meta: EntityMetadata): Promise<EntityMetadata> {
    if (meta.layer !== 'flights') return meta;
    const referenceTimeMs = Number.isFinite(meta.lastSeenMs) ? meta.lastSeenMs : this.now();
    const offline = applyOfflineFlightEnrichment({ ...meta, lastSeenMs: referenceTimeMs });
    if (!this.upstreamEnabled || !this.fetchFn) {
      return offline;
    }

    const icaoHex = meta.entityId.toString(16).toUpperCase().padStart(6, '0');
    const cleanCallsign = meta.callsign.trim().toUpperCase();
    const callsignParam =
      VALID_CALLSIGN_QUERY_RE.test(cleanCallsign) && !cleanCallsign.startsWith('ICAO')
        ? cleanCallsign
        : '';

    const [aircraftFields, airlabsFields] = await Promise.all([
      this.lookupAircraftAndRoute(icaoHex, callsignParam),
      this.airlabsApiKey && callsignParam
        ? this.lookupAirLabsSchedule(callsignParam)
        : Promise.resolve(null),
    ]);

    return mergeFlightEnrichment(offline, aircraftFields, airlabsFields, referenceTimeMs);
  }

  private async lookupAircraftAndRoute(
    icaoHex: string,
    callsignParam: string,
  ): Promise<FlightEnrichmentFields | null> {
    const cacheKey = `${icaoHex}|${callsignParam}`;
    const nowMs = this.now();

    const cached = this.positiveCache.get(cacheKey);
    if (cached) {
      if (nowMs < cached.expiresAtMs) {
        return cached.fields;
      }
      this.positiveCache.delete(cacheKey);
    }

    const negExp = this.negativeCache.get(cacheKey);
    if (negExp !== undefined) {
      if (nowMs < negExp) {
        return null;
      }
      this.negativeCache.delete(cacheKey);
    }

    const existing = this.inFlight.get(cacheKey);
    if (existing) {
      return existing;
    }

    const task = this.fetchUpstreamEnrichment(icaoHex, callsignParam, cacheKey);
    this.inFlight.set(cacheKey, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(cacheKey);
    }
  }

  private async lookupAirLabsSchedule(callsignParam: string): Promise<AirLabsScheduleFields | null> {
    if (!this.airlabsApiKey) return null;
    const nowMs = this.now();
    if (nowMs < this.airlabsBackoffUntilMs) {
      return null;
    }

    const cached = this.airlabsPositiveCache.get(callsignParam);
    if (cached) {
      if (nowMs < cached.expiresAtMs) {
        return cached.fields;
      }
      this.airlabsPositiveCache.delete(callsignParam);
    }

    const negExp = this.airlabsNegativeCache.get(callsignParam);
    if (negExp !== undefined) {
      if (nowMs < negExp) {
        return null;
      }
      this.airlabsNegativeCache.delete(callsignParam);
    }

    const existing = this.airlabsInFlight.get(callsignParam);
    if (existing) {
      return existing;
    }

    const task = this.fetchAirLabsSchedule(callsignParam);
    this.airlabsInFlight.set(callsignParam, task);
    try {
      return await task;
    } finally {
      this.airlabsInFlight.delete(callsignParam);
    }
  }

  private async fetchJsonWithTimeout(url: string): Promise<{ status: number; json: unknown | null }> {
    if (!this.fetchFn) return { status: 0, json: null };
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
    try {
      const res = await this.fetchFn(url, {
        headers: { Accept: 'application/json' },
        signal: controller?.signal,
      });
      if (!res.ok) {
        return { status: res.status, json: null };
      }
      const json = await res.json();
      return { status: res.status, json };
    } catch {
      return { status: 0, json: null };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private recordPositive(key: string, fields: FlightEnrichmentFields): void {
    if (this.positiveCache.size >= this.maxPositiveCache) {
      const oldest = this.positiveCache.keys().next().value;
      if (oldest !== undefined) this.positiveCache.delete(oldest);
    }
    this.positiveCache.set(key, { fields, expiresAtMs: this.now() + POSITIVE_TTL_MS });
  }

  private recordNegative(key: string, ttlMs: number): void {
    if (this.negativeCache.size >= this.maxNegativeCache) {
      const oldest = this.negativeCache.keys().next().value;
      if (oldest !== undefined) this.negativeCache.delete(oldest);
    }
    this.negativeCache.set(key, this.now() + ttlMs);
  }

  private recordAirLabsPositive(key: string, fields: AirLabsScheduleFields): void {
    if (this.airlabsPositiveCache.size >= this.maxPositiveCache) {
      const oldest = this.airlabsPositiveCache.keys().next().value;
      if (oldest !== undefined) this.airlabsPositiveCache.delete(oldest);
    }
    this.airlabsPositiveCache.set(key, {
      fields,
      expiresAtMs: this.now() + AIRLABS_POSITIVE_TTL_MS,
    });
  }

  private recordAirLabsNegative(key: string, ttlMs: number): void {
    if (this.airlabsNegativeCache.size >= this.maxNegativeCache) {
      const oldest = this.airlabsNegativeCache.keys().next().value;
      if (oldest !== undefined) this.airlabsNegativeCache.delete(oldest);
    }
    this.airlabsNegativeCache.set(key, this.now() + ttlMs);
  }

  private async fetchUpstreamEnrichment(
    icaoHex: string,
    callsignParam: string,
    cacheKey: string,
  ): Promise<FlightEnrichmentFields | null> {
    const adsbdbUrl = callsignParam
      ? `${this.adsbdbBaseUrl}/${encodeURIComponent(icaoHex)}?callsign=${encodeURIComponent(callsignParam)}`
      : `${this.adsbdbBaseUrl}/${encodeURIComponent(icaoHex)}`;

    const primary = await this.fetchJsonWithTimeout(adsbdbUrl);
    if (primary.json) {
      const parsed = parseAdsbdbPayload(primary.json);
      if (parsed) {
        this.recordPositive(cacheKey, parsed);
        return parsed;
      }
    }

    // Secondary lookup on HexDB if ADSBDB did not have this ICAO24 hex
    if (primary.status === 404 || primary.status === 0) {
      const secondary = await this.fetchJsonWithTimeout(
        `${this.hexdbBaseUrl}/${encodeURIComponent(icaoHex)}`,
      );
      if (secondary.json) {
        const parsedHex = parseHexdbPayload(secondary.json);
        if (parsedHex) {
          this.recordPositive(cacheKey, parsedHex);
          return parsedHex;
        }
      }
      this.recordNegative(
        cacheKey,
        primary.status === 404 && secondary.status === 404
          ? NEGATIVE_404_TTL_MS
          : NEGATIVE_ERR_TTL_MS,
      );
      return null;
    }

    this.recordNegative(cacheKey, NEGATIVE_ERR_TTL_MS);
    return null;
  }

  private async fetchAirLabsSchedule(callsignParam: string): Promise<AirLabsScheduleFields | null> {
    if (!this.airlabsApiKey) return null;
    const url = `${this.airlabsBaseUrl}?flight_icao=${encodeURIComponent(callsignParam)}&api_key=${encodeURIComponent(this.airlabsApiKey)}`;
    const res = await this.fetchJsonWithTimeout(url);

    if (res.status === 429 || res.status === 402 || res.status === 403) {
      this.airlabsBackoffUntilMs = this.now() + AIRLABS_RATE_LIMIT_BACKOFF_MS;
      return null;
    }

    if (res.json) {
      const { result, quotaExceeded } = parseAirLabsFlightPayload(res.json);
      if (quotaExceeded) {
        this.airlabsBackoffUntilMs = this.now() + AIRLABS_RATE_LIMIT_BACKOFF_MS;
        return null;
      }
      if (result) {
        this.recordAirLabsPositive(callsignParam, result);
        return result;
      }
      this.recordAirLabsNegative(callsignParam, AIRLABS_NEGATIVE_404_TTL_MS);
      return null;
    }

    this.recordAirLabsNegative(
      callsignParam,
      res.status === 404 ? AIRLABS_NEGATIVE_404_TTL_MS : AIRLABS_NEGATIVE_ERR_TTL_MS,
    );
    return null;
  }
}
