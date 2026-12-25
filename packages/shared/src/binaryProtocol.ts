import {
  BINARY_HEADER_BYTES,
  BINARY_MAGIC,
  BINARY_PROTOCOL_VERSION,
  BINARY_RECORD_BYTES,
  LAYER_CODE_FLIGHTS,
  LAYER_CODE_SHIPS,
  MAX_UINT32,
} from './constants.js';
import type { BinaryEntityRecord, TelemetryFrame, TelemetryLayer } from './types.js';

export class BinaryProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BinaryProtocolError';
  }
}

export type BinaryFrameInput = ArrayBuffer | ArrayBufferView;

function safeFormatValue(value: unknown): string {
  if (typeof value === 'symbol') return value.toString();
  try {
    return String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

function layerToCode(layer: TelemetryLayer): number {
  switch (layer) {
    case 'flights':
      return LAYER_CODE_FLIGHTS;
    case 'ships':
      return LAYER_CODE_SHIPS;
    default:
      throw new BinaryProtocolError(
        `Unsupported telemetry layer: ${safeFormatValue(layer)}. Expected "flights" or "ships".`,
      );
  }
}

function codeToLayer(code: number): TelemetryLayer {
  switch (code) {
    case LAYER_CODE_FLIGHTS:
      return 'flights';
    case LAYER_CODE_SHIPS:
      return 'ships';
    default:
      throw new BinaryProtocolError(`Unsupported telemetry layer code: ${code}`);
  }
}

function validateEntityFields(
  entityId: number,
  lat: number,
  lon: number,
  alt: number,
  heading: number,
  speed: number,
): void {
  if (typeof entityId !== 'number' || !Number.isInteger(entityId) || entityId < 0 || entityId > MAX_UINT32) {
    throw new BinaryProtocolError(
      `entityId must be an unsigned 32-bit integer, got: ${safeFormatValue(entityId)}`,
    );
  }
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new BinaryProtocolError(`Entity ${entityId} has invalid latitude: ${safeFormatValue(lat)}`);
  }
  if (typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new BinaryProtocolError(`Entity ${entityId} has invalid longitude: ${safeFormatValue(lon)}`);
  }
  if (typeof alt !== 'number' || !Number.isFinite(Math.fround(alt))) {
    throw new BinaryProtocolError(
      `Entity ${entityId} has non-finite or float32-overflow altitude: ${safeFormatValue(alt)}`,
    );
  }
  if (typeof heading !== 'number' || !Number.isFinite(Math.fround(heading))) {
    throw new BinaryProtocolError(
      `Entity ${entityId} has non-finite or float32-overflow heading: ${safeFormatValue(heading)}`,
    );
  }
  if (typeof speed !== 'number' || !Number.isFinite(Math.fround(speed)) || speed < 0) {
    throw new BinaryProtocolError(`Entity ${entityId} has invalid speed: ${safeFormatValue(speed)}`);
  }
}

function toDataView(input: BinaryFrameInput): DataView {
  if (input instanceof ArrayBuffer) {
    try {
      return new DataView(input);
    } catch (err) {
      throw new BinaryProtocolError(
        `Invalid or detached ArrayBuffer: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (ArrayBuffer.isView(input)) {
    try {
      return new DataView(input.buffer, input.byteOffset, input.byteLength);
    } catch (err) {
      throw new BinaryProtocolError(
        `Invalid or detached ArrayBufferView: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  throw new BinaryProtocolError(
    'Invalid binary frame input: expected ArrayBuffer or ArrayBufferView (Uint8Array, DataView, or Buffer).',
  );
}

export function encodeTelemetryFrame(
  frame: Omit<TelemetryFrame, 'version'> & { version?: number },
): ArrayBuffer {
  if (!frame || typeof frame !== 'object') {
    throw new BinaryProtocolError('Telemetry frame must be a non-null object.');
  }

  const version = frame.version ?? BINARY_PROTOCOL_VERSION;
  if (version !== BINARY_PROTOCOL_VERSION) {
    throw new BinaryProtocolError(`Unsupported protocol version: ${safeFormatValue(version)}`);
  }

  const layerCode = layerToCode(frame.layer);

  if (typeof frame.timestampMs !== 'number' || !Number.isFinite(frame.timestampMs)) {
    throw new BinaryProtocolError(
      `Frame timestampMs must be a finite number, got: ${safeFormatValue(frame.timestampMs)}`,
    );
  }

  if (!Array.isArray(frame.entities)) {
    throw new BinaryProtocolError('Frame entities must be an array.');
  }

  const count = frame.entities.length;
  const totalBytes = BINARY_HEADER_BYTES + count * BINARY_RECORD_BYTES;
  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);

  view.setUint16(0, BINARY_MAGIC, true);
  view.setUint8(2, version);
  view.setUint8(3, layerCode);
  view.setFloat64(4, frame.timestampMs, true);
  view.setUint32(12, count, true);

  let offset = BINARY_HEADER_BYTES;
  for (let i = 0; i < count; i++) {
    const entity = frame.entities[i];
    if (!entity || typeof entity !== 'object') {
      throw new BinaryProtocolError(`Entity at index ${i} must be a non-null object.`);
    }

    validateEntityFields(
      entity.entityId,
      entity.lat,
      entity.lon,
      entity.alt,
      entity.heading,
      entity.speed,
    );

    view.setUint32(offset, entity.entityId, true);
    view.setFloat32(offset + 4, entity.lat, true);
    view.setFloat32(offset + 8, entity.lon, true);
    view.setFloat32(offset + 12, entity.alt, true);
    view.setFloat32(offset + 16, entity.heading, true);
    view.setFloat32(offset + 20, entity.speed, true);
    offset += BINARY_RECORD_BYTES;
  }

  return buffer;
}

export function decodeTelemetryFrame(input: BinaryFrameInput): TelemetryFrame {
  const view = toDataView(input);

  if (view.byteLength < BINARY_HEADER_BYTES) {
    throw new BinaryProtocolError(
      `Frame too short: expected at least ${BINARY_HEADER_BYTES} bytes, got ${view.byteLength}`,
    );
  }

  const magic = view.getUint16(0, true);
  if (magic !== BINARY_MAGIC) {
    throw new BinaryProtocolError(
      `Invalid frame magic: expected 0x${BINARY_MAGIC.toString(16)}, got 0x${magic.toString(16)}`,
    );
  }

  const version = view.getUint8(2);
  if (version !== BINARY_PROTOCOL_VERSION) {
    throw new BinaryProtocolError(
      `Unsupported protocol version: expected ${BINARY_PROTOCOL_VERSION}, got ${version}`,
    );
  }

  const layer = codeToLayer(view.getUint8(3));
  const timestampMs = view.getFloat64(4, true);
  if (!Number.isFinite(timestampMs)) {
    throw new BinaryProtocolError(`Decoded non-finite frame timestampMs: ${String(timestampMs)}`);
  }

  const count = view.getUint32(12, true);
  const expectedBytes = BINARY_HEADER_BYTES + count * BINARY_RECORD_BYTES;
  if (view.byteLength !== expectedBytes) {
    throw new BinaryProtocolError(
      `Frame byte length mismatch: expected ${expectedBytes} bytes for ${count} entities, got ${view.byteLength}`,
    );
  }

  const entities = new Array<BinaryEntityRecord>(count);
  let offset = BINARY_HEADER_BYTES;
  for (let i = 0; i < count; i++) {
    const entityId = view.getUint32(offset, true);
    const lat = view.getFloat32(offset + 4, true);
    const lon = view.getFloat32(offset + 8, true);
    const alt = view.getFloat32(offset + 12, true);
    const heading = view.getFloat32(offset + 16, true);
    const speed = view.getFloat32(offset + 20, true);

    validateEntityFields(entityId, lat, lon, alt, heading, speed);

    entities[i] = { entityId, lat, lon, alt, heading, speed };
    offset += BINARY_RECORD_BYTES;
  }

  return {
    version,
    layer,
    timestampMs,
    entities,
  };
}
