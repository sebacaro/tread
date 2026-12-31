'use client';

import { useEffect, useRef, useState } from 'react';
import { projectClick, type ClickLayout } from '../lib/heatmap-projection';
import { HeatmapReplayBackground } from './heatmap-replay-background';
import { Badge, pill } from './research/ui';

type ClickPoint = ClickLayout & { x: number; y: number; hitType: string; screen: string | null };
type AttentionCell = { screen: string; gridX: number; gridY: number; count: number };
type ScreenShot = { screen: string; url: string };
type ScreenElementMetric = {
  key: string;
  label: string;
  kind: 'success' | 'misclick';
  clicks: number;
  clickShare: number;
  avgDurationMs: number | null;
  participants: number;
};
type ScreenMetric = {
  screen: string;
  participants: number;
  avgDurationMs: number | null;
  successRate: number;
  elements: ScreenElementMetric[];
};

const CLICK_TYPES = [
  { type: 'hit', symbol: '○', label: 'Hotspot (hit)', color: '#0369a1' },
  { type: 'stray', symbol: '□', label: 'Interactivo fuera de hotspot (stray)', color: '#7e22ce' },
  { type: 'miss', symbol: '×', label: 'Sin elemento interactivo (miss)', color: '#be123c' },
];

// Legacy callers without a project cannot resolve recording backgrounds.
const BLANK_PHONE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="390" height="844"><rect width="390" height="844" fill="#e2e8f0"/></svg>')}`;

function formatDuration(ms: number | null) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 60) return `${seconds.toFixed(2).replace('.', ',')} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)} min ${whole % 60} s`;
}

function formatPercent(ratio: number) {
  return `${(ratio * 100).toFixed(1)}%`;
}

// Jet-style thermal gradient (cold → hot), matching the conventional click-heatmap look.
let heatGradient: Uint8ClampedArray | null = null;
function getHeatGradient() {
  if (heatGradient) return heatGradient;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 1;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createLinearGradient(0, 0, 256, 0);
  gradient.addColorStop(0, 'rgba(37,99,235,0)');
  gradient.addColorStop(0.25, 'rgba(37,99,235,1)');
  gradient.addColorStop(0.5, 'rgba(34,197,94,1)');
  gradient.addColorStop(0.75, 'rgba(250,204,21,1)');
  gradient.addColorStop(1, 'rgba(239,68,68,1)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 256, 1);
  heatGradient = ctx.getImageData(0, 0, 256, 1).data;
  return heatGradient;
}

function drawThermalHeatmap(context: CanvasRenderingContext2D, width: number, height: number, points: ClickPoint[]) {
  if (width <= 0 || height <= 0 || points.length === 0) return;

  // Pass 1: accumulate click density as alpha-only blobs on an offscreen canvas.
  const density = document.createElement('canvas');
  density.width = width;
  density.height = height;
  const densityCtx = density.getContext('2d')!;
  const radius = Math.max(28, Math.min(width, height) * 0.045);
  for (const point of points) {
    const { x: cx, y: cy } = projectClick(point, width, height);
    const blob = densityCtx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    blob.addColorStop(0, 'rgba(0,0,0,0.3)');
    blob.addColorStop(1, 'rgba(0,0,0,0)');
    densityCtx.fillStyle = blob;
    densityCtx.beginPath();
    densityCtx.arc(cx, cy, radius, 0, Math.PI * 2);
    densityCtx.fill();
  }

  // Pass 2: remap accumulated alpha through the thermal gradient (cold → hot).
  const gradient = getHeatGradient();
  const imageData = densityCtx.getImageData(0, 0, width, height);
  const pixels = imageData.data;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    if (alpha === 0) continue;
    const lut = alpha * 4;
    pixels[i] = gradient[lut];
    pixels[i + 1] = gradient[lut + 1];
    pixels[i + 2] = gradient[lut + 2];
    pixels[i + 3] = Math.min(255, Math.round(gradient[lut + 3] * 0.75));
  }
  densityCtx.putImageData(imageData, 0, 0);
  context.drawImage(density, 0, 0);
  // Shapes identify click types independently of the density colors.
  context.lineWidth = 2;
  for (const point of points) {
    const style = CLICK_TYPES.find(({ type }) => type === point.hitType);
    if (!style) continue;
    const { x, y } = projectClick(point, width, height);
    context.strokeStyle = style.color;
    context.beginPath();
    if (point.hitType === 'hit') context.arc(x, y, 5, 0, Math.PI * 2);
    else if (point.hitType === 'stray') context.rect(x - 5, y - 5, 10, 10);
    else {
      context.moveTo(x - 5, y - 5);
      context.lineTo(x + 5, y + 5);
      context.moveTo(x + 5, y - 5);
      context.lineTo(x - 5, y + 5);
    }
    context.stroke();
  }
}

export function SessionHeatmap({
  screenshotUrl,
  points,
  projectId,
  screenshots = [],
  screenMetrics = [],
  version,
  includeTests = false,
}: {
  screenshotUrl: string | null;
  points: ClickPoint[];
  projectId?: string;
  screenshots?: ScreenShot[];
  screenMetrics?: ScreenMetric[];
  version?: number;
  includeTests?: boolean;
}) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<'clicks' | 'attention'>('clicks');
  const [attention, setAttention] = useState<{ projectId: string; cells: AttentionCell[] } | null>(null);
  const [attentionError, setAttentionError] = useState<string | null>(null);
  const [selectedScreen, setSelectedScreen] = useState('');
  const [selectedClickScreen, setSelectedClickScreen] = useState('');
  const cells = attention?.projectId === projectId ? attention?.cells : undefined;
  const screens = Array.from(new Set(cells?.map((cell) => cell.screen)));
  const screen = screens.includes(selectedScreen) ? selectedScreen : screens[0];

  const captured = screenshots.map((s) => s.screen);
  const clicked = Array.from(new Set(points.flatMap((p) => (p.screen ? [p.screen] : [])))).sort();
  // A single uploaded image cannot stand for several screens.
  const perScreen = screenshots.length > 0 || clicked.length > 1 || (!screenshotUrl && clicked.length > 0);
  const uncaptured = perScreen ? clicked.filter((name) => !captured.includes(name)) : [];
  const clickScreenNames = [...captured, ...uncaptured];
  const firstWithClicks = clickScreenNames.find((name) => points.some((p) => p.screen === name)) ?? clickScreenNames[0];
  const activeClickScreen = clickScreenNames.includes(selectedClickScreen) ? selectedClickScreen : firstWithClicks;
  // In an activity, success is the result in the activities table, not a hotspot hit.
  const showSuccess = !version;
  const captureFor = (name: string) => screenshots.find((s) => s.screen === name)?.url;
  const clickScreenshotUrl = perScreen ? (captureFor(activeClickScreen) ?? (projectId ? null : BLANK_PHONE)) : screenshotUrl;
  // Scroll has its own screen picker. With one capture per screen, another screen's image is never a stand-in.
  const activeScreenshotUrl = mode === 'clicks'
    ? clickScreenshotUrl
    : screenshots.length > 0 && screen ? (captureFor(screen) ?? null) : screenshotUrl;
  const clickPoints = perScreen ? points.filter((p) => p.screen === activeClickScreen) : points;
  const activeScreenMetric = screenMetrics.find((m) => m.screen === activeClickScreen);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [hiddenClicks, setHiddenClicks] = useState(0);
  const [shown, setShown] = useState<{ url: string; ratio: number } | null>(null);
  const automaticScreen = mode === 'clicks' ? activeClickScreen : screen;
  const automatic = !activeScreenshotUrl && !!projectId && !!automaticScreen;
  const ready = automatic || (!!shown && shown.url === activeScreenshotUrl);
  // Phone captures are shown whole, so the bottom bar is never hidden. Full-page captures keep scrolling.
  const fitWidth = !automatic && shown && ready && shown.ratio >= 1 / 2.6 ? `min(420px, calc((70vh - 2px) * ${shown.ratio}))` : undefined;

  useEffect(() => {
    const image = imageRef.current;
    if (!image) return;
    const failed = () => setFailedUrl(activeScreenshotUrl);
    const loaded = () => {
      setFailedUrl(null);
      if (activeScreenshotUrl && image.naturalHeight > 0) setShown({ url: activeScreenshotUrl, ratio: image.naturalWidth / image.naturalHeight });
    };
    image.addEventListener('error', failed);
    image.addEventListener('load', loaded);
    // It may also have finished loading before this ran.
    if (image.complete && image.naturalWidth > 0) queueMicrotask(loaded);
    // A server-rendered image may have failed before hydration.
    if (image.complete && image.naturalWidth === 0) queueMicrotask(failed);
    return () => {
      image.removeEventListener('error', failed);
      image.removeEventListener('load', loaded);
    };
  }, [activeScreenshotUrl]);

  useEffect(() => {
    if (mode !== 'attention' || !projectId || attention?.projectId === projectId || attentionError) return;
    const controller = new AbortController();

    fetch(`/api/projects/${projectId}/attention?${version === undefined ? '' : `version=${version}&`}pruebas=${includeTests ? '1' : '0'}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('attention request failed');
        return response.json() as Promise<{ cells: AttentionCell[] }>;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setAttention({ projectId, cells: data.cells });
        setAttentionError(null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setAttentionError('No se pudo cargar el movimiento. Vuelve a seleccionar «Movimiento» para reintentar.');
      });

    return () => controller.abort();
  }, [mode, projectId, version, includeTests, attention, attentionError]);

  useEffect(() => {
    const image = automatic ? surfaceRef.current : imageRef.current;
    const canvas = canvasRef.current;
    if (!image || !canvas) return;

    function draw() {
      if (!image || !canvas) return;
      const surface = automatic ? image.querySelector('[data-replay-surface]') : image;
      const { width = 0, height = 0 } = surface?.getBoundingClientRect() ?? {};
      if (automatic) canvas.style.visibility = height > 0 ? 'visible' : 'hidden';
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      const context = canvas.getContext('2d');
      if (!context) return;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);

      if (mode === 'attention') {
        const maxCount = (cells ?? []).reduce((max, cell) => Math.max(max, cell.count), 1);
        for (const cell of cells ?? []) {
          if (cell.screen !== screen) continue;
          const alpha = 0.15 + 0.45 * (cell.count / maxCount);
          context.fillStyle = `rgba(59,130,246,${alpha})`;
          context.fillRect(cell.gridX * width / 20, cell.gridY * height / 20, width / 20, height / 20);
        }
        return;
      }

      const projectedPoints = automatic ? clickPoints.map(point => ({ ...point, scrollTop: (point.scrollTop ?? 0) - Number((surface as HTMLElement | null)?.dataset.scrollTop ?? 0) })) : clickPoints;
      drawThermalHeatmap(context, width, height, projectedPoints);
      // A click scrolled further down than the capture reaches has nowhere to be drawn.
      setHiddenClicks(width > 0 && height > 0
        ? projectedPoints.filter((point) => { const { y } = projectClick(point, width, height); return y > height + 1 || (automatic && y < 0); }).length : 0);
    }

    const observer = new ResizeObserver(draw);
    observer.observe(image);
    image.addEventListener('load', draw);
    draw();

    return () => {
      observer.disconnect();
      image.removeEventListener('load', draw);
    };
  }, [activeScreenshotUrl, clickPoints, mode, cells, screen, automatic, automaticScreen]);

  if (!clickScreenshotUrl && !projectId) {
    return (
      <p className="px-4 py-10 text-center text-sm text-slate-600">
        No hay captura ni grabación disponible para este mapa de calor.
      </p>
    );
  }

  return (
    <div className="p-4 sm:px-5">
      <div className="mb-3 flex flex-wrap items-center gap-1" role="group" aria-label="Tipo de mapa">
        <button type="button" aria-pressed={mode === 'clicks'} onClick={() => setMode('clicks')} className={pill(mode === 'clicks')}>
          Clics
        </button>
        <button type="button" aria-pressed={mode === 'attention'} disabled={!projectId} onClick={() => { setAttentionError(null); setMode('attention'); }} className={pill(mode === 'attention')}>
          Movimiento
        </button>
      </div>
      {mode === 'clicks' && clickScreenNames.length > 1 && (
        <div className="mb-3 flex flex-wrap items-center gap-1" role="group" aria-label="Pantalla del mapa de calor de clics">
          <span className="mr-1 text-sm text-slate-600">Pantalla:</span>
          {clickScreenNames.map((name) => (
            <button key={name} type="button" aria-pressed={activeClickScreen === name} onClick={() => setSelectedClickScreen(name)} className={`${pill(activeClickScreen === name)} capitalize`}>
              {name}
            </button>
          ))}
        </div>
      )}
      {mode === 'attention' && screens.length > 1 && (
        <div className="mb-3 flex flex-wrap items-center gap-1" role="group" aria-label="Pantalla del mapa de movimiento">
          <span className="mr-1 text-sm text-slate-600">Pantalla:</span>
          {screens.map((name) => (
            <button key={name} type="button" aria-pressed={screen === name} onClick={() => setSelectedScreen(name)} className={`${pill(screen === name)} capitalize`}>
              {name}
            </button>
          ))}
        </div>
      )}
      {mode === 'clicks' && activeScreenMetric ? (
        <div className={`mb-3 grid gap-3 rounded-xl border border-slate-200 p-3 ${showSuccess ? 'grid-cols-3' : 'grid-cols-2'}`}>
          <div>
            <div className="text-sm text-slate-600">Participantes</div>
            <div className="mt-0.5 text-lg font-semibold text-slate-900 tabular-nums">{activeScreenMetric.participants}</div>
          </div>
          <div>
            <div className="text-sm text-slate-600">Duración promedio</div>
            <div className="mt-0.5 text-lg font-semibold text-slate-900 tabular-nums">{formatDuration(activeScreenMetric.avgDurationMs)}</div>
          </div>
          {showSuccess && (
            <div>
              <div className="text-sm text-slate-600">Tasa de éxito</div>
              <div className="mt-0.5 text-lg font-semibold text-slate-900 tabular-nums">{formatPercent(activeScreenMetric.successRate)}</div>
            </div>
          )}
        </div>
      ) : null}
      {mode === 'clicks' && uncaptured.includes(activeClickScreen) && !automatic && (
        <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          Sin captura de la pantalla {activeClickScreen}. Los clics se muestran sobre un fondo vacío.
        </p>
      )}
      {failedUrl && failedUrl === activeScreenshotUrl ? (
        <p role="alert" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          No se pudo cargar la captura. Es posible que el almacenamiento no esté disponible; vuelve a cargar la página en unos minutos.
        </p>
      ) : null}
      {activeScreenshotUrl || automatic ? (
        <div className={`${automatic ? '' : 'max-h-[70vh] overflow-y-auto'} rounded-lg border border-slate-200 bg-slate-50`}>
          {/* Screenshots can come in at any native resolution (a full-page capture, a retina export, …) — cap the
              display width to a sane mobile-mockup size instead of trusting the file's own pixel dimensions. */}
          <div ref={surfaceRef} className="relative mx-auto w-full max-w-[420px]" style={{ maxWidth: fitWidth }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- Native image dimensions keep the canvas aligned. */}
            {automatic ? <HeatmapReplayBackground key={`${projectId}/${automaticScreen}/${version}`} projectId={projectId!} screen={automaticScreen} version={version} includeTests={includeTests} /> : <img
              key={activeScreenshotUrl}
              ref={imageRef}
              src={activeScreenshotUrl!}
              alt="Captura del prototipo"
              className="block h-auto w-full"
            />}
            <canvas
              ref={canvasRef}
              role="img"
              aria-label={mode === 'clicks' ? `Mapa de calor de ${clickPoints.length} clics sobre el prototipo` : `Mapa de movimiento${screen ? ` en ${screen}` : ''} sobre el prototipo`}
              className={`pointer-events-none absolute inset-0 h-full w-full ${ready ? '' : 'invisible'}`}
            />
          </div>
          {!ready && failedUrl !== activeScreenshotUrl && <p className="p-10 text-center text-sm text-slate-600">Cargando captura…</p>}
        </div>
      ) : (
        <p className="rounded-lg border border-slate-200 bg-slate-50 p-10 text-center text-sm text-slate-600">
          {screen ? `No hay captura de la pantalla ${screen}.` : 'Todavía no hay datos de pantalla para generar el fondo.'}
        </p>
      )}
      <p className="mt-3 text-center text-xs text-slate-600" role="status">
        {mode === 'clicks'
          ? clickPoints.length === 0 ? 'Todavía no hay clics registrados.' : 'Rojo = más clics concentrados, azul = menos.'
          : attentionError ?? (
            !cells ? 'Cargando movimiento…' : cells.length === 0 ? 'Todavía no hay datos de movimiento.' : 'Azul más intenso = más movimientos del puntero'
          )}
      </p>
      {mode === 'clicks' && (
        <ul aria-label="Tipos de clic en la pantalla seleccionada" className="mt-3 flex flex-wrap justify-center gap-4 text-xs">
          {CLICK_TYPES.map(({ type, symbol, label, color }) => (
            <li key={type} style={{ color }}>
              <span aria-hidden="true">{symbol} </span>{label}: {clickPoints.filter((point) => point.hitType === type).length}
            </li>
          ))}
        </ul>
      )}
      {mode === 'clicks' && hiddenClicks > 0 && (
        <p className="mt-1 text-center text-xs text-amber-800">
          {automatic ? `${hiddenClicks} clics quedan fuera del encuadre grabado.` : `${hiddenClicks === 1 ? '1 clic queda' : `${hiddenClicks} clics quedan`} bajo el borde de la captura. Sube una captura de la página completa para verlos.`}
        </p>
      )}
      {mode === 'clicks' && activeScreenMetric && activeScreenMetric.elements.length > 0 ? (
        <div className="mt-4 border-t border-slate-200 pt-4">
          <h3 className="text-sm font-semibold text-slate-900">Clics por elemento</h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Primer clic de cada participante en esta pantalla.{showSuccess && ' Los éxitos y los clics fallidos comparten el mismo total de participantes.'}
          </p>
          <ul className="mt-3 space-y-2">
            {activeScreenMetric.elements.map((element) => (
              <li key={element.key} className="rounded-xl border border-slate-200 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium text-slate-900">{element.label}</span>
                  {showSuccess && <Badge tone={element.kind === 'success' ? 'success' : 'danger'}>{element.kind === 'success' ? 'Éxito' : 'Clic fallido'}</Badge>}
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                  <span>Clics: {element.clicks} ({formatPercent(element.clickShare)})</span>
                  <span>Duración promedio: {formatDuration(element.avgDurationMs)}</span>
                  <span>Participantes: {element.participants}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
