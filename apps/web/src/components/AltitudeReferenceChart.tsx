import { haversineKm, type EntityTrackPoint } from '@meridian/shared';
import { useId, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { getMessages, type Locale } from '../i18n/translations';

export interface FlightAltitudeChartProps {
  altitudeM: number;
  speedMs: number;
  verticalRateMs?: number;
  trackPoints: readonly EntityTrackPoint[];
  locale?: Locale;
}

export interface SatelliteAltitudeChartProps {
  altitudeKm: number;
  locale?: Locale;
}

export interface EarthquakeDepthChartProps {
  depthKm: number;
  magnitude: number;
  locale?: Locale;
}

export interface FlightProfileStats {
  minAltM: number;
  maxAltM: number;
  peakIndex: number;
  deltaAltM: number;
  avgSpeedKts: number;
  minSpeedKts: number;
  maxSpeedKts: number;
  spanSec: number;
  yMinM: number;
  yMaxM: number;
  yTicksM: number[];
}

/**
 * Estimate standard atmosphere Mach number from ground speed (m/s) and altitude (m).
 */
export function estimateMachNumber(speedMs: number, altitudeM: number): number {
  if (!Number.isFinite(speedMs) || speedMs <= 0) return 0;
  // ISA temperature lapse: 288.15 K at sea level -> 216.65 K at 11 km tropopause
  const safeAlt = Math.max(0, Math.min(20_000, Number.isFinite(altitudeM) ? altitudeM : 0));
  const tempK = safeAlt < 11_000 ? 288.15 - 0.0065 * safeAlt : 216.65;
  const speedOfSoundMs = Math.sqrt(1.4 * 287.05 * tempK);
  return speedMs / speedOfSoundMs;
}

export function computeTrackDistanceKm(points: readonly EntityTrackPoint[]): number {
  if (points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    total += haversineKm(a.lat, a.lon, b.lat, b.lon);
  }
  return total;
}

/**
 * Compute clean aerospace profile metrics and nicely-rounded Y-axis grid ticks
 * without over-amplifying tiny 10m barometric altimeter noise.
 */
export function computeFlightProfileStats(
  points: readonly EntityTrackPoint[],
  fallbackAltM: number,
  fallbackSpeedMs: number,
  projectedEndAltM?: number,
): FlightProfileStats {
  const safeFallbackAlt = Number.isFinite(fallbackAltM) ? Math.max(0, fallbackAltM) : 0;
  const safeFallbackKts =
    Number.isFinite(fallbackSpeedMs) && fallbackSpeedMs > 0 ? fallbackSpeedMs * 1.943844 : 0;

  if (points.length === 0) {
    const lo = Math.min(safeFallbackAlt, projectedEndAltM ?? safeFallbackAlt);
    const hi = Math.max(safeFallbackAlt, projectedEndAltM ?? safeFallbackAlt);
    const yMinM = Math.max(0, Math.floor((lo - 1_500) / 1_000) * 1_000);
    const yMaxM = Math.max(yMinM + 3_000, Math.ceil((hi + 1_500) / 1_000) * 1_000);
    const step = Math.max(1_000, Math.round((yMaxM - yMinM) / 3 / 500) * 500);
    return {
      minAltM: safeFallbackAlt,
      maxAltM: safeFallbackAlt,
      peakIndex: 0,
      deltaAltM: 0,
      avgSpeedKts: safeFallbackKts,
      minSpeedKts: safeFallbackKts,
      maxSpeedKts: safeFallbackKts,
      spanSec: 0,
      yMinM,
      yMaxM,
      yTicksM: [yMinM, yMinM + step, Math.min(yMaxM, yMinM + step * 2), yMaxM],
    };
  }

  let minAltM = Infinity;
  let maxAltM = -Infinity;
  let peakIndex = 0;
  let speedSumKts = 0;
  let minSpeedKts = Infinity;
  let maxSpeedKts = -Infinity;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i]!;
    const alt = Number.isFinite(pt.alt) ? Math.max(0, pt.alt) : safeFallbackAlt;
    if (alt < minAltM) minAltM = alt;
    if (alt > maxAltM) {
      maxAltM = alt;
      peakIndex = i;
    }
    const kts = Number.isFinite(pt.speed) && pt.speed > 0 ? pt.speed * 1.943844 : 0;
    speedSumKts += kts;
    if (kts < minSpeedKts) minSpeedKts = kts;
    if (kts > maxSpeedKts) maxSpeedKts = kts;
  }

  const first = points[0]!;
  const last = points[points.length - 1]!;
  const deltaAltM =
    (Number.isFinite(last.alt) ? last.alt : safeFallbackAlt) -
    (Number.isFinite(first.alt) ? first.alt : safeFallbackAlt);
  const spanSec = Math.max(0, Math.round((last.timestampMs - first.timestampMs) / 1000));

  const loBound =
    projectedEndAltM !== undefined ? Math.min(minAltM, projectedEndAltM) : minAltM;
  const hiBound =
    projectedEndAltM !== undefined ? Math.max(maxAltM, projectedEndAltM) : maxAltM;
  const rawSpan = Math.max(2_000, hiBound - loBound);
  const pad = Math.max(500, rawSpan * 0.18);
  const roundUnit = rawSpan >= 8_000 ? 2_000 : rawSpan >= 4_000 ? 1_000 : 500;
  let yMinM = Math.max(0, Math.floor((loBound - pad) / roundUnit) * roundUnit);
  let yMaxM = Math.ceil((hiBound + pad) / roundUnit) * roundUnit;
  if (yMaxM - yMinM < 2_000) {
    yMaxM = yMinM + 2_000;
  }
  if (yMinM <= 500) yMinM = 0;

  const yTicksM = [
    yMinM,
    Math.round((yMinM + (yMaxM - yMinM) / 3) / 100) * 100,
    Math.round((yMinM + ((yMaxM - yMinM) * 2) / 3) / 100) * 100,
    yMaxM,
  ];

  return {
    minAltM,
    maxAltM,
    peakIndex,
    deltaAltM,
    avgSpeedKts: speedSumKts / points.length,
    minSpeedKts,
    maxSpeedKts,
    spanSec,
    yMinM,
    yMaxM,
    yTicksM,
  };
}

/**
 * Build a smooth monotone-safe SVG cubic Bezier path (Fritsch-Carlson) so curves
 * look crisp and fluid without ever artificially overshooting min/max altitude bounds.
 */
export function buildMonotoneSvgPath(coords: ReadonlyArray<{ x: number; y: number }>): string {
  const n = coords.length;
  if (n === 0) return '';
  if (n === 1) return `M ${coords[0]!.x.toFixed(1)} ${coords[0]!.y.toFixed(1)}`;
  if (n === 2) {
    return `M ${coords[0]!.x.toFixed(1)} ${coords[0]!.y.toFixed(1)} L ${coords[1]!.x.toFixed(1)} ${coords[1]!.y.toFixed(1)}`;
  }

  const dx: number[] = new Array(n - 1);
  const slope: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = Math.max(1e-4, coords[i + 1]!.x - coords[i]!.x);
    slope[i] = (coords[i + 1]!.y - coords[i]!.y) / dx[i]!;
  }

  const tangents: number[] = new Array(n);
  tangents[0] = slope[0]!;
  tangents[n - 1] = slope[n - 2]!;
  for (let i = 1; i < n - 1; i++) {
    const s0 = slope[i - 1]!;
    const s1 = slope[i]!;
    if (s0 * s1 <= 0) {
      tangents[i] = 0;
    } else {
      const w0 = 2 * dx[i]! + dx[i - 1]!;
      const w1 = dx[i]! + 2 * dx[i - 1]!;
      tangents[i] = (w0 + w1) / (w0 / s0 + w1 / s1);
    }
  }

  let d = `M ${coords[0]!.x.toFixed(1)} ${coords[0]!.y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = coords[i]!;
    const p1 = coords[i + 1]!;
    const h = dx[i]! / 3;
    const cp1x = p0.x + h;
    const cp1y = p0.y + tangents[i]! * h;
    const cp2x = p1.x - h;
    const cp2y = p1.y - tangents[i + 1]! * h;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

function formatAxisMeters(meters: number): string {
  if (meters <= 0) return '0';
  if (meters >= 1_000) {
    const km = meters / 1_000;
    return Number.isInteger(km) ? `${km}k` : `${km.toFixed(1)}k`;
  }
  return `${Math.round(meters)}`;
}

function formatUtcHms(epochMs: number): string {
  if (!Number.isFinite(epochMs)) return '--:--';
  return new Date(epochMs).toISOString().slice(11, 19);
}

function formatDurationShort(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec <= 0) return '0s';
  if (totalSec < 60) return `${totalSec}s`;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

/**
 * Aerospace HUD Flight Altitude Reference Scale (對照高度表) + Interactive EICAS Elevation & Speed Profile.
 */
export function FlightAltitudeChart({
  altitudeM,
  speedMs,
  verticalRateMs,
  trackPoints,
  locale = 'en',
}: FlightAltitudeChartProps) {
  const t = getMessages(locale).inspector;
  const gradientId = useId();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [showSpeedOverlay, setShowSpeedOverlay] = useState(true);

  const safeAlt = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const maxScaleM = safeAlt > 14_500 ? 20_000 : 15_000;
  const clampedPct = Math.max(0, Math.min(100, (safeAlt / maxScaleM) * 100));
  const flightLevel = Math.round((safeAlt * 3.28084) / 100);
  const mach = estimateMachNumber(speedMs, safeAlt);
  const groundSpeedKts = Number.isFinite(speedMs) && speedMs > 0 ? Math.round(speedMs * 1.943844) : 0;
  // ADS-B reports ground speed (not True Airspeed); avoid showing misleading supersonic Mach > 0.96 caused by jet-stream tailwinds
  const speedBadge =
    mach >= 0.25 && mach <= 0.96
      ? ` · ~M ${mach.toFixed(2)}`
      : groundSpeedKts >= 150
        ? ` · GS ${groundSpeedKts} kt`
        : '';

  const benchmarks = [
    { meters: 508, label: t.altRefTaipei101 },
    { meters: 3_952, label: t.altRefYushan },
    { meters: 8_849, label: t.altRefEverest },
    { meters: 12_000, label: t.altRefStratosphere },
  ];

  const cruiseMinPct = (10_000 / maxScaleM) * 100;
  const cruiseMaxPct = (12_000 / maxScaleM) * 100;

  const hasVerticalRate = typeof verticalRateMs === 'number' && Number.isFinite(verticalRateMs);
  const vRateFpm = hasVerticalRate ? Math.round(verticalRateMs * 196.85) : 0;
  const vRateState = !hasVerticalRate
    ? null
    : verticalRateMs > 0.6
      ? 'climb'
      : verticalRateMs < -0.6
        ? 'descent'
        : 'level';

  const trackDistKm = computeTrackDistanceKm(trackPoints);
  const hasMultiPointTrack = trackPoints.length >= 2;
  const projected15MinAltM = hasVerticalRate
    ? Math.max(0, Math.min(20_000, safeAlt + verticalRateMs * 900))
    : safeAlt;

  const stats = computeFlightProfileStats(
    trackPoints,
    safeAlt,
    speedMs,
    hasMultiPointTrack ? undefined : projected15MinAltM,
  );

  // Interactive EICAS SVG Chart geometry
  const svgW = 260;
  const svgH = 112;
  const padLeft = 32;
  const padRight = 8;
  const padTop = 10;
  const padBottom = 20;
  const plotW = svgW - padLeft - padRight;
  const plotH = svgH - padTop - padBottom;
  const plotBottom = padTop + plotH;

  const yRange = Math.max(1, stats.yMaxM - stats.yMinM);
  const altToY = (altM: number) =>
    plotBottom - Math.max(0, Math.min(1, (altM - stats.yMinM) / yRange)) * plotH;

  const speedSpanKts = Math.max(80, stats.maxSpeedKts - stats.minSpeedKts);
  const speedMinKts = Math.max(0, stats.minSpeedKts - speedSpanKts * 0.2);
  const speedMaxKts = stats.maxSpeedKts + speedSpanKts * 0.2;
  const speedToY = (kts: number) =>
    plotBottom -
    Math.max(0, Math.min(1, (kts - speedMinKts) / Math.max(1, speedMaxKts - speedMinKts))) * plotH;

  const altCoords: Array<{ x: number; y: number }> = [];
  const speedCoords: Array<{ x: number; y: number }> = [];

  if (hasMultiPointTrack) {
    const tStart = trackPoints[0]!.timestampMs;
    const tEnd = trackPoints[trackPoints.length - 1]!.timestampMs;
    const tSpan = tEnd - tStart;

    for (let i = 0; i < trackPoints.length; i++) {
      const pt = trackPoints[i]!;
      const frac =
        tSpan > 0 ? Math.max(0, Math.min(1, (pt.timestampMs - tStart) / tSpan)) : i / (trackPoints.length - 1);
      const x = padLeft + frac * plotW;
      altCoords.push({ x, y: altToY(pt.alt) });
      const kts = Number.isFinite(pt.speed) && pt.speed > 0 ? pt.speed * 1.943844 : 0;
      speedCoords.push({ x, y: speedToY(kts) });
    }
  }

  const altCurvePath = hasMultiPointTrack ? buildMonotoneSvgPath(altCoords) : '';
  const altAreaPath =
    hasMultiPointTrack && altCoords.length >= 2
      ? `${altCurvePath} L ${altCoords[altCoords.length - 1]!.x.toFixed(1)} ${plotBottom.toFixed(1)} L ${altCoords[0]!.x.toFixed(1)} ${plotBottom.toFixed(1)} Z`
      : '';
  const speedCurvePath =
    hasMultiPointTrack && showSpeedOverlay && stats.maxSpeedKts > 0
      ? buildMonotoneSvgPath(speedCoords)
      : '';

  // Commercial cruise band (10,000 - 12,000 m) clamped to visible chart Y-range
  const cruiseTopM = Math.min(stats.yMaxM, 12_000);
  const cruiseBotM = Math.max(stats.yMinM, 10_000);
  const hasCruiseBand = cruiseTopM > cruiseBotM;
  const cruiseRectY = hasCruiseBand ? altToY(cruiseTopM) : 0;
  const cruiseRectH = hasCruiseBand ? Math.max(1, altToY(cruiseBotM) - cruiseRectY) : 0;

  // Mt. Everest (8,849 m) horizontal reference line when within Y-range
  const showEverestLine = stats.yMinM < 8_849 && stats.yMaxM > 8_849;
  const everestY = showEverestLine ? altToY(8_849) : 0;

  // Peak & live endpoint markers
  const peakPt =
    hasMultiPointTrack && stats.maxAltM - stats.minAltM >= 120 ? altCoords[stats.peakIndex] : null;
  const lastPt = hasMultiPointTrack ? altCoords[altCoords.length - 1]! : null;
  const activeHoverIdx =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < trackPoints.length ? hoveredIdx : null;
  const hoveredTrackPt = activeHoverIdx !== null ? trackPoints[activeHoverIdx]! : null;
  const hoveredAltCoord = activeHoverIdx !== null ? altCoords[activeHoverIdx]! : null;
  const hoveredSpeedCoord = activeHoverIdx !== null ? speedCoords[activeHoverIdx]! : null;

  // Instantaneous climb rate around hovered point
  let hoveredVRateMs: number | null = null;
  if (activeHoverIdx !== null && hasMultiPointTrack) {
    const prevIdx = Math.max(0, activeHoverIdx - 1);
    const nextIdx = Math.min(trackPoints.length - 1, activeHoverIdx + 1);
    const dtSec = (trackPoints[nextIdx]!.timestampMs - trackPoints[prevIdx]!.timestampMs) / 1000;
    if (dtSec > 0.5) {
      hoveredVRateMs = (trackPoints[nextIdx]!.alt - trackPoints[prevIdx]!.alt) / dtSec;
    }
  }

  const handleChartPointerMove = (e: ReactPointerEvent<SVGRectElement>) => {
    if (!hasMultiPointTrack || altCoords.length === 0) return;
    const svgEl = e.currentTarget.ownerSVGElement;
    if (!svgEl) return;
    const rect = svgEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * svgW;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < altCoords.length; i++) {
      const d = Math.abs(altCoords[i]!.x - relX);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    setHoveredIdx(bestIdx);
  };

  const deltaAltRounded = Math.round(stats.deltaAltM);
  const deltaAltText =
    deltaAltRounded > 15
      ? `+${deltaAltRounded.toLocaleString('en-US')} m`
      : deltaAltRounded < -15
        ? `${deltaAltRounded.toLocaleString('en-US')} m`
        : '±0 m';
  const deltaAltClass =
    deltaAltRounded > 15
      ? 'text-emerald-300'
      : deltaAltRounded < -15
        ? 'text-orange-300'
        : 'text-slate-300';

  const startTsMs = hasMultiPointTrack ? trackPoints[0]!.timestampMs : null;
  const endTsMs = hasMultiPointTrack ? trackPoints[trackPoints.length - 1]!.timestampMs : null;
  const midTsMs = startTsMs !== null && endTsMs !== null ? Math.round((startTsMs + endTsMs) / 2) : null;

  return (
    <div
      className="space-y-2 border-t border-hud-border/40 pt-2"
      data-testid="inspector-flight-altitude-chart"
    >
      <div className="flex items-center justify-between text-[10px] tracking-widest text-slate-400">
        <span>{t.altitudeScaleTitle}</span>
        <span
          className="tabular-nums font-semibold text-amber-300"
          title={speedBadge ? t.machGroundSpeedTooltip : undefined}
        >
          {safeAlt >= 3_000 ? `FL${String(flightLevel).padStart(3, '0')}` : `${Math.round(safeAlt)} m`}
          {speedBadge}
        </span>
      </div>

      {/* Horizontal Altitude Comparison Gauge with Landmark Benchmarks */}
      <div className="space-y-1">
        <div className="relative h-5 w-full overflow-hidden border border-hud-border/60 bg-slate-950/90">
          {/* Commercial Cruise Band (10,000 - 12,000 m) */}
          <div
            className="absolute inset-y-0 bg-sky-500/20"
            style={{ left: `${cruiseMinPct}%`, width: `${cruiseMaxPct - cruiseMinPct}%` }}
            title={t.altRefCruiseBand}
          />
          {/* Benchmark Tick Lines */}
          {benchmarks.map((bm) => {
            const pct = (bm.meters / maxScaleM) * 100;
            return (
              <div
                key={bm.meters}
                className="absolute inset-y-0 w-px bg-slate-500/60"
                style={{ left: `${pct}%` }}
                title={`${bm.label} (${bm.meters.toLocaleString('en-US')} m)`}
              />
            );
          })}
          {/* Current Aircraft Altitude Fill & Bright Indicator */}
          <div
            className="absolute inset-y-0 left-0 bg-gradient-to-r from-amber-500/35 to-amber-400/75"
            style={{ width: `${clampedPct}%` }}
          />
          <div
            className="absolute inset-y-0 w-0.5 bg-amber-200 shadow-[0_0_6px_#fbbf24]"
            style={{ left: `calc(${clampedPct}% - 1px)` }}
          />
        </div>

        {/* Benchmark Legend Chips */}
        <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[9px] tabular-nums text-slate-400">
          {benchmarks.map((bm) => {
            const above = safeAlt >= bm.meters;
            return (
              <div key={bm.meters} className="flex items-center justify-between gap-1">
                <span className={above ? 'text-slate-200' : 'text-slate-500'}>
                  {above ? '▲' : '·'} {bm.label}
                </span>
                <span>{bm.meters.toLocaleString('en-US')}m</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Vertical Rate & Track Summary */}
      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] tabular-nums">
        {vRateState && (
          <span
            className={
              vRateState === 'climb'
                ? 'text-emerald-300'
                : vRateState === 'descent'
                  ? 'text-orange-300'
                  : 'text-slate-300'
            }
            data-testid="inspector-vertical-rate"
          >
            {vRateState === 'climb'
              ? `▲ ${t.climbLabel} +${verticalRateMs!.toFixed(1)} m/s (+${vRateFpm} fpm)`
              : vRateState === 'descent'
                ? `▼ ${t.descentLabel} ${verticalRateMs!.toFixed(1)} m/s (${vRateFpm} fpm)`
                : `— ${t.levelFlightLabel}`}
          </span>
        )}
        <span className="text-hud-accent" data-testid="inspector-track-summary">
          {t.trackSummary(trackPoints.length, Math.round(trackDistKm))}
        </span>
      </div>

      {/* Rich Interactive EICAS Track Altitude & Ground Speed Profile Chart */}
      <div
        className="space-y-1.5 border border-hud-border/50 bg-slate-950/85 p-2"
        data-testid="inspector-altitude-profile-panel"
      >
        <div className="flex items-center justify-between gap-1 text-[9px] tracking-wider text-slate-400">
          <span className="truncate font-semibold text-slate-300">{t.altitudeProfileLabel}</span>
          {hasMultiPointTrack && (
            <button
              type="button"
              onClick={() => setShowSpeedOverlay((v) => !v)}
              aria-pressed={showSpeedOverlay}
              aria-label={t.profileSpeedOverlayTooltip}
              title={t.profileSpeedOverlayTooltip}
              data-testid="altitude-profile-speed-toggle"
              className={`shrink-0 border px-1 py-0 text-[8.5px] tracking-wider transition ${
                showSpeedOverlay
                  ? 'border-sky-400/70 bg-sky-500/15 text-sky-300'
                  : 'border-hud-border/40 bg-slate-900/60 text-slate-500 hover:text-slate-300'
              }`}
            >
              -- {t.profileSpeedOverlay}
            </button>
          )}
        </div>

        {/* Live Waypoint Hover Readout Bar */}
        <div
          className="flex min-h-[14px] items-center justify-between text-[9px] tabular-nums"
          data-testid="inspector-altitude-readout"
        >
          {hoveredTrackPt ? (
            <>
              <span className="text-sky-300">{formatUtcHms(hoveredTrackPt.timestampMs)} UTC</span>
              <span className="text-amber-200">
                {Math.round(hoveredTrackPt.alt).toLocaleString('en-US')} m (FL
                {String(Math.round((hoveredTrackPt.alt * 3.28084) / 100)).padStart(3, '0')})
              </span>
              <span className="text-cyan-300">
                {Math.round(hoveredTrackPt.speed * 1.943844)} kt
                {hoveredVRateMs !== null
                  ? ` · ${hoveredVRateMs >= 0 ? '+' : ''}${hoveredVRateMs.toFixed(1)} m/s`
                  : ''}
              </span>
            </>
          ) : (
            <span className="text-slate-500">
              {hasMultiPointTrack ? t.profileHoverHint : t.profileCollectingHint}
            </span>
          )}
        </div>

        <svg
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="h-28 w-full select-none overflow-visible"
          role="img"
          aria-label={t.altitudeProfileLabel}
          data-testid="inspector-altitude-sparkline"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#fbbf24" stopOpacity="0.38" />
              <stop offset="100%" stopColor="#fbbf24" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Commercial Cruise Band (10-12 km) */}
          {hasCruiseBand && (
            <g>
              <rect
                x={padLeft}
                y={cruiseRectY}
                width={plotW}
                height={cruiseRectH}
                fill="rgba(56, 189, 248, 0.11)"
              />
              {cruiseRectH >= 9 && (
                <text
                  x={padLeft + plotW - 2}
                  y={cruiseRectY + 8}
                  textAnchor="end"
                  fontSize="6.5"
                  fill="rgba(125, 211, 252, 0.65)"
                >
                  10–12km
                </text>
              )}
            </g>
          )}

          {/* Horizontal Y-Axis Gridlines & Labels */}
          {stats.yTicksM.map((tickM, idx) => {
            const y = altToY(tickM);
            return (
              <g key={`${idx}-${tickM}`}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={padLeft + plotW}
                  y2={y}
                  stroke={idx === 0 ? 'rgba(148, 163, 184, 0.35)' : 'rgba(148, 163, 184, 0.16)'}
                  strokeWidth={idx === 0 ? '0.9' : '0.6'}
                  strokeDasharray={idx === 0 ? undefined : '2 2'}
                />
                <text
                  x={padLeft - 4}
                  y={y + 2.5}
                  textAnchor="end"
                  fontSize="7.5"
                  fill="#94a3b8"
                >
                  {formatAxisMeters(tickM)}
                </text>
              </g>
            );
          })}

          {/* Mt. Everest Reference Line (8,849 m) */}
          {showEverestLine && (
            <g>
              <line
                x1={padLeft}
                y1={everestY}
                x2={padLeft + plotW}
                y2={everestY}
                stroke="rgba(148, 163, 184, 0.4)"
                strokeWidth="0.7"
                strokeDasharray="3 2"
              />
              <text
                x={padLeft + 3}
                y={everestY - 2}
                fontSize="6.5"
                fill="rgba(148, 163, 184, 0.72)"
              >
                ▲ 8.85k
              </text>
            </g>
          )}

          {/* Multi-Point Recorded Profile */}
          {hasMultiPointTrack ? (
            <>
              <path d={altAreaPath} fill={`url(#${gradientId})`} />
              {speedCurvePath && (
                <path
                  d={speedCurvePath}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="1.25"
                  strokeDasharray="3 2"
                  strokeOpacity="0.82"
                />
              )}
              <path
                d={altCurvePath}
                fill="none"
                stroke="#fbbf24"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {/* Peak Marker */}
              {peakPt && (
                <g>
                  <circle
                    cx={peakPt.x}
                    cy={peakPt.y}
                    r="2.4"
                    fill="#0f172a"
                    stroke="#fde68a"
                    strokeWidth="1.2"
                  />
                  <text
                    x={Math.min(padLeft + plotW - 24, Math.max(padLeft + 26, peakPt.x))}
                    y={Math.max(padTop + 7, peakPt.y - 4.5)}
                    textAnchor="middle"
                    fontSize="6.5"
                    fill="#fde68a"
                  >
                    {t.profilePeakBadge} {formatAxisMeters(stats.maxAltM)}
                  </text>
                </g>
              )}

              {/* Current Endpoint Marker */}
              {lastPt && (
                <g>
                  <circle cx={lastPt.x} cy={lastPt.y} r="4.5" fill="rgba(251, 191, 36, 0.25)" />
                  <circle cx={lastPt.x} cy={lastPt.y} r="2.3" fill="#fef08a" />
                </g>
              )}

              {/* Interactive Hover Crosshair */}
              {hoveredAltCoord && (
                <g>
                  <line
                    x1={hoveredAltCoord.x}
                    y1={padTop}
                    x2={hoveredAltCoord.x}
                    y2={plotBottom}
                    stroke="#38bdf8"
                    strokeWidth="0.9"
                    strokeDasharray="2 2"
                  />
                  {showSpeedOverlay && hoveredSpeedCoord && (
                    <circle
                      cx={hoveredSpeedCoord.x}
                      cy={hoveredSpeedCoord.y}
                      r="2.5"
                      fill="#38bdf8"
                      stroke="#020617"
                      strokeWidth="1"
                    />
                  )}
                  <circle
                    cx={hoveredAltCoord.x}
                    cy={hoveredAltCoord.y}
                    r="3.2"
                    fill="#fbbf24"
                    stroke="#020617"
                    strokeWidth="1.2"
                  />
                </g>
              )}

              {/* X-Axis Time Labels */}
              {startTsMs !== null && (
                <text x={padLeft} y={svgH - 4} fontSize="7" fill="#94a3b8">
                  {formatUtcHms(startTsMs)}
                </text>
              )}
              {midTsMs !== null && stats.spanSec >= 10 && (
                <text
                  x={padLeft + plotW / 2}
                  y={svgH - 4}
                  textAnchor="middle"
                  fontSize="7"
                  fill="#64748b"
                >
                  {formatUtcHms(midTsMs).slice(0, 5)}
                </text>
              )}
              {endTsMs !== null && (
                <text x={padLeft + plotW} y={svgH - 4} textAnchor="end" fontSize="7" fill="#cbd5e1">
                  {formatUtcHms(endTsMs)}
                </text>
              )}

              {/* Transparent Hover Hit Surface */}
              <rect
                x={padLeft}
                y={padTop}
                width={plotW}
                height={plotH}
                fill="transparent"
                className="cursor-crosshair"
                onPointerMove={handleChartPointerMove}
                onPointerLeave={() => setHoveredIdx(null)}
              />
            </>
          ) : (
            /* Single-point live collecting mode: show current altitude + 15-min V/S projection */
            <g>
              <line
                x1={padLeft + 10}
                y1={altToY(safeAlt)}
                x2={padLeft + plotW - 6}
                y2={altToY(projected15MinAltM)}
                stroke="#fbbf24"
                strokeWidth="1.6"
                strokeDasharray="4 3"
                strokeOpacity="0.85"
              />
              <circle cx={padLeft + 10} cy={altToY(safeAlt)} r="4.5" fill="rgba(251, 191, 36, 0.25)" />
              <circle cx={padLeft + 10} cy={altToY(safeAlt)} r="2.4" fill="#fef08a" />
              <text x={padLeft} y={svgH - 4} fontSize="7" fill="#cbd5e1">
                {t.profileNowLabel}
              </text>
              <text x={padLeft + plotW} y={svgH - 4} textAnchor="end" fontSize="7" fill="#64748b">
                +15m
              </text>
            </g>
          )}
        </svg>

        {/* Compact 4-Metric Flight Profile Telemetry Strip (stacked label/value prevents narrow-rail wrapping) */}
        <div
          className="grid grid-cols-2 gap-x-2 gap-y-1.5 border-t border-hud-border/30 pt-1.5 tabular-nums"
          data-testid="inspector-altitude-profile-stats"
        >
          <div className="min-w-0">
            <div className="text-[8.5px] tracking-wider text-slate-400">{t.profileMinMaxLabel}</div>
            <div className="truncate text-[10px] font-medium text-slate-200">
              {Math.round(stats.minAltM).toLocaleString('en-US')}–
              {Math.round(stats.maxAltM).toLocaleString('en-US')} m
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[8.5px] tracking-wider text-slate-400">{t.profileDeltaLabel}</div>
            <div className={`truncate text-[10px] font-medium ${deltaAltClass}`}>
              {deltaAltText}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[8.5px] tracking-wider text-slate-400">{t.profileAvgSpeedLabel}</div>
            <div className="truncate text-[10px] font-medium text-sky-300">
              {Math.round(stats.avgSpeedKts)} kt
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[8.5px] tracking-wider text-slate-400">{t.profileSpanLabel}</div>
            <div className="truncate text-[10px] font-medium text-slate-200">
              {hasMultiPointTrack ? formatDurationShort(stats.spanSec) : '+15m'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Logarithmic Orbital Altitude Reference Scale for Satellites.
 */
export function SatelliteAltitudeChart({
  altitudeKm,
  locale = 'en',
}: SatelliteAltitudeChartProps) {
  const t = getMessages(locale).inspector;
  const safeKm = Math.max(100, Number.isFinite(altitudeKm) ? altitudeKm : 400);
  const logMin = Math.log10(100);
  const logMax = Math.log10(42_000);
  const toPct = (km: number) =>
    Math.max(0, Math.min(100, ((Math.log10(Math.max(100, km)) - logMin) / (logMax - logMin)) * 100));

  const pct = toPct(safeKm);
  const refs = [
    { km: 420, label: 'ISS 420km' },
    { km: 550, label: 'Starlink 550km' },
    { km: 20_200, label: 'GPS 20.2k' },
    { km: 35_786, label: 'GEO 35.8k' },
  ];

  return (
    <div
      className="space-y-1 border-t border-hud-border/40 pt-2"
      data-testid="inspector-sat-altitude-chart"
    >
      <div className="flex items-center justify-between text-[10px] tracking-widest text-slate-400">
        <span>{t.orbitScaleTitle}</span>
        <span className="tabular-nums text-sky-300">{Math.round(safeKm).toLocaleString('en-US')} km</span>
      </div>
      <div className="relative h-3.5 w-full overflow-hidden border border-hud-border/60 bg-slate-950/90">
        {refs.map((r) => (
          <div
            key={r.km}
            className="absolute inset-y-0 w-px bg-slate-500/60"
            style={{ left: `${toPct(r.km)}%` }}
            title={r.label}
          />
        ))}
        <div
          className="absolute inset-y-0 left-0 bg-gradient-to-r from-sky-500/30 to-sky-400/75"
          style={{ width: `${pct}%` }}
        />
        <div
          className="absolute inset-y-0 w-0.5 bg-sky-200 shadow-[0_0_6px_#38bdf8]"
          style={{ left: `calc(${pct}% - 1px)` }}
        />
      </div>
      <div className="flex justify-between text-[9px] tabular-nums text-slate-400">
        <span>LEO</span>
        <span>MEO (20k)</span>
        <span>GEO (35.8k)</span>
      </div>
    </div>
  );
}

/**
 * Subsurface Depth Reference Scale for Earthquakes.
 */
export function EarthquakeDepthChart({
  depthKm,
  magnitude,
  locale = 'en',
}: EarthquakeDepthChartProps) {
  const t = getMessages(locale).inspector;
  const safeDepth = Math.max(0, Number.isFinite(depthKm) ? depthKm : 0);
  const maxDepthKm = safeDepth > 300 ? 700 : 300;
  const pct = Math.max(0, Math.min(100, (safeDepth / maxDepthKm) * 100));
  const depthClass =
    safeDepth < 70
      ? t.depthShallow
      : safeDepth < 300
        ? t.depthIntermediate
        : t.depthDeep;

  const barTone =
    magnitude >= 6
      ? 'from-red-500/40 to-red-400/80'
      : magnitude >= 5
        ? 'from-orange-500/40 to-orange-400/80'
        : 'from-amber-500/40 to-amber-400/80';

  return (
    <div
      className="space-y-1 border-t border-hud-border/40 pt-2"
      data-testid="inspector-quake-depth-chart"
    >
      <div className="flex items-center justify-between text-[10px] tracking-widest text-slate-400">
        <span>{t.quakeDepthScaleTitle}</span>
        <span className="tabular-nums text-orange-300">
          {safeDepth.toFixed(1)} km · {depthClass}
        </span>
      </div>
      <div className="relative h-4 w-full overflow-hidden border border-hud-border/60 bg-slate-950/90">
        <div
          className="absolute inset-y-0 w-px bg-slate-500/60"
          style={{ left: `${(10 / maxDepthKm) * 100}%` }}
          title="10 km"
        />
        <div
          className="absolute inset-y-0 w-px bg-slate-500/60"
          style={{ left: `${(35 / maxDepthKm) * 100}%` }}
          title={`35 km (${t.crustLabel})`}
        />
        <div
          className="absolute inset-y-0 w-px bg-slate-500/60"
          style={{ left: `${(70 / maxDepthKm) * 100}%` }}
          title="70 km"
        />
        <div
          className={`absolute inset-y-0 left-0 bg-gradient-to-r ${barTone}`}
          style={{ width: `${pct}%` }}
        />
        <div
          className="absolute inset-y-0 w-0.5 bg-orange-200"
          style={{ left: `calc(${pct}% - 1px)` }}
        />
      </div>
      <div className="flex justify-between text-[9px] tabular-nums text-slate-400">
        <span>0 km</span>
        <span>35 km ({t.crustLabel})</span>
        <span>70 km</span>
        <span>{maxDepthKm} km</span>
      </div>
    </div>
  );
}
