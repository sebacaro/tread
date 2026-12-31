'use client';

import { useEffect, useRef, useState } from 'react';
import type { Replayer } from 'rrweb';
import type { ReplayManifest } from '@/lib/replay';
import { replayTapPosition, REPLAY_TAP_DURATION } from '@/lib/replay-taps';
import 'rrweb/dist/style.css';
import { Modal } from '@/components/research/modal';
import { DANGER, FIELD, FOCUS_RING, PRIMARY, QUIET, QUIET_DANGER } from '@/components/research/ui';

const MARKER_LABELS: Record<string, string> = {
  start: 'Inicio', click: 'Clic', mousemove: 'Movimiento', scroll: 'Desplazamiento', finish: 'Fin', abandon: 'Abandono',
  replay_error: 'Error de grabación', task_start: 'Inicio de actividad', task_end: 'Fin de actividad', interruption: 'Interrupción',
  hit: 'Acierto', stray: 'Fuera de zona', miss: 'Fallo', suspend: 'Pausa', resume: 'Reanudación', timeout: 'Tiempo agotado',
};
const markerWord = (value: string) => MARKER_LABELS[value] ?? value;

type ReplayEvents = ConstructorParameters<typeof Replayer>[0];

// While paused, rrweb freezes CSS animations. After a seek they freeze on their first frame, so content with an
// entry fade stays invisible. A zero duration shows the end state instead; playback keeps the original animations.
const pausedAnimationRules = [
  'html.rrweb-paused *, html.rrweb-paused *::before, html.rrweb-paused *::after { animation-duration: 0s !important; animation-delay: 0s !important; }',
];

function timeLabel(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function ReplayPlayer({ projectId, manifest, editor }: { projectId: string; manifest: ReplayManifest; editor: boolean }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const replayerRef = useRef<Replayer | null>(null);
  const clearTapsRef = useRef<() => void>(() => {});
  const firstSnapshotRef = useRef(0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [taskOffset, setTaskOffset] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [skipInactive, setSkipInactive] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const endpoint = `/api/projects/${projectId}/sessions/${manifest.sessionId}/replay`;

  useEffect(() => {
    const root = rootRef.current;
    const viewport = viewportRef.current;
    if (deleted || !root || !viewport || !manifest.chunks.length) return;
    const controller = new AbortController();
    let player: Replayer | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let observer: ResizeObserver | undefined;
    const taps = new Map<HTMLElement, Animation>();
    function clearTaps() {
      for (const [tap, animation] of taps) { animation.cancel(); tap.remove(); }
      taps.clear();
    }
    clearTapsRef.current = clearTaps;

    async function load() {
      try {
        if (typeof DecompressionStream !== 'function') throw new Error('unsupported');
        const { Replayer } = await import('rrweb');
        const events: ReplayEvents = [];
        for (const chunk of manifest.chunks) {
          const response = await fetch(`${endpoint}/chunks/${chunk.seq}`, { signal: controller.signal, cache: 'no-store' });
          if (response.status === 503) {
            if (!controller.signal.aborted) setError('El almacenamiento de grabaciones está temporalmente no disponible. Los resultados del estudio siguen disponibles.');
            return;
          }
          if (!response.ok || !response.body) throw new Error('chunk unavailable');
          const incoming = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json() as ReplayEvents;
          for (const event of incoming) events.push(event);
        }
        if (controller.signal.aborted) return;
        if (!events.some((event) => typeof event !== 'string' && event.type === 2)) throw new Error('snapshot unavailable');
        player = new Replayer(events, { root: root!, skipInactive: true, speed: 1, showWarning: false,
          plugins: [{ handler(event, isSync, { replayer }) {
            if (isSync || event.type !== 3) return;
            const position = replayTapPosition(event.data);
            if (!position) return;
            const tap = document.createElement('span');
            tap.dataset.replayTap = '';
            tap.setAttribute('aria-hidden', 'true');
            // rrweb has just mapped the recorded coordinates, including any nested frame offset.
            const cursor = replayer.wrapper.querySelector<HTMLElement>('.replayer-mouse');
            Object.assign(tap.style, { position: 'absolute', left: cursor?.style.left || `${position.x}px`,
              top: cursor?.style.top || `${position.y}px`, width: '36px', height: '36px',
              boxSizing: 'border-box', border: '3px solid #2563eb', borderRadius: '50%',
              background: 'rgb(37 99 235 / 25%)', pointerEvents: 'none', zIndex: '10',
              transform: 'translate(-50%, -50%)' });
            replayer.wrapper.append(tap);
            const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            const animation = tap.animate([
              { opacity: 1, transform: 'translate(-50%, -50%) scale(1)' },
              { opacity: 0, transform: `translate(-50%, -50%) scale(${reduced ? 1 : 1.8})` },
            ], { duration: REPLAY_TAP_DURATION, easing: 'ease-out', fill: 'forwards' });
            taps.set(tap, animation);
            animation.onfinish = () => { tap.remove(); taps.delete(tap); };
          } }],
          insertStyleRules: [...pausedAnimationRules, '.pt-no-capture { display: none !important; }'] });
        player.enableInteract();
        player.iframe.title = 'Grabación de la sesión; desplázate para explorar el contenido';
        replayerRef.current = player;
        const meta = player.getMetaData();
        const snapshot = events.find((event) => typeof event !== 'string' && event.type === 2);
        firstSnapshotRef.current = snapshot && typeof snapshot !== 'string' ? snapshot.timestamp - meta.startTime + 1 : 0;
        const taskStart = events.find((event) => typeof event !== 'string' && event.type === 5 && event.data.tag === 'task-start');
        const payload = taskStart && typeof taskStart !== 'string' && taskStart.type === 5
          ? taskStart.data.payload as { taskStartedAtLocal?: number } : null;
        const taskTime = payload?.taskStartedAtLocal ?? Date.parse(manifest.taskStartedAt ?? '');
        setTaskOffset(Number.isFinite(taskTime) ? taskTime - meta.startTime : 0);
        setDuration(meta.totalTime);
        player.on('finish', () => setPlaying(false));
        let dimensions = { width: player.iframe.width ? Number(player.iframe.width) : 1024, height: player.iframe.height ? Number(player.iframe.height) : 768 };
        function resize() {
          if (!player || !viewport || !dimensions.width) return;
          const style = getComputedStyle(viewport);
          const width = viewport.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          const scale = Math.min(1, Math.max(0, width) / dimensions.width);
          player.wrapper.style.width = `${dimensions.width}px`;
          player.wrapper.style.height = `${dimensions.height}px`;
          player.wrapper.style.transform = `scale(${scale})`;
          player.wrapper.style.transformOrigin = 'top left';
          root!.style.width = `${dimensions.width * scale}px`;
          root!.style.height = `${dimensions.height * scale}px`;
        }
        player.on('resize', (size) => { dimensions = size as typeof dimensions; resize(); });
        observer = new ResizeObserver(resize);
        observer.observe(viewport!);
        resize();
        timer = setInterval(() => { if (player) setCurrentTime(player.getCurrentTime()); }, 100);
        player.pause(0);
        setReady(true);
      } catch {
        if (!controller.signal.aborted) setError('No se pudo cargar la grabación. Recarga la página para reintentar.');
      }
    }
    void load();
    return () => {
      controller.abort();
      clearInterval(timer);
      observer?.disconnect();
      clearTaps();
      player?.destroy();
      replayerRef.current = null;
    };
  }, [endpoint, manifest, deleted]);

  function seek(offset: number) {
    const player = replayerRef.current;
    if (!player) return;
    const time = Math.min(duration, Math.max(0, offset));
    clearTapsRef.current();
    // rrweb only rebuilds a snapshot that is earlier than the target, so seeking before the first one keeps the
    // screen that was showing.
    const target = Math.max(time, firstSnapshotRef.current);
    if (playing) player.play(target);
    else player.pause(target);
    setCurrentTime(time);
  }

  function togglePlayback() {
    const player = replayerRef.current;
    if (!player) return;
    if (playing) { player.pause(); clearTapsRef.current(); }
    else player.play(currentTime >= duration ? 0 : currentTime);
    setPlaying(!playing);
  }

  async function deleteRecording() {
    setConfirming(false);
    setDeleting(true);
    try {
      const response = await fetch(endpoint, { method: 'DELETE' });
      if (!response.ok) throw new Error('delete failed');
      setDeleted(true);
    } catch {
      setError('No se pudo eliminar la grabación. Vuelve a intentarlo.');
    } finally {
      setDeleting(false);
    }
  }

  if (deleted || manifest.chunks.length === 0) return <p className="p-6 text-sm text-slate-600">{deleted ? 'Grabación eliminada.' : 'Esta sesión no tiene grabación disponible.'}</p>;

  return (
    <div className="space-y-4 p-4 sm:px-5">
      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {!ready && !error && <p role="status" className="text-sm text-slate-600">Cargando grabación…</p>}
      <div ref={viewportRef} aria-label="Reproducción de la sesión" className="max-h-[70vh] overflow-auto rounded-lg border border-slate-200 bg-slate-100 p-2">
        <div ref={rootRef} className="relative mx-auto overflow-hidden" />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 text-sm text-slate-700">
        <button type="button" onClick={togglePlayback} disabled={!ready} className={`${PRIMARY} min-w-28`}>{playing ? 'Pausar' : 'Reproducir'}</button>
        <span className="tabular-nums">{timeLabel(currentTime)} / {timeLabel(duration)}</span>
        <label className="flex items-center gap-2">Velocidad
          <select value={speed} onChange={(event) => { const value = Number(event.target.value); setSpeed(value); replayerRef.current?.setConfig({ speed: value }); }} className={`${FIELD} mt-0 w-24`}>
            {[0.5, 1, 2, 4].map((value) => <option key={value} value={value}>{String(value).replace('.', ',')}×</option>)}
          </select>
        </label>
        <label className="flex min-h-10 cursor-pointer items-center gap-2"><input type="checkbox" className={`h-4 w-4 accent-blue-700 ${FOCUS_RING}`} checked={skipInactive} onChange={(event) => { setSkipInactive(event.target.checked); replayerRef.current?.setConfig({ skipInactive: event.target.checked }); }} />Saltar inactividad</label>
        {editor && <button type="button" disabled={deleting} onClick={() => setConfirming(true)} className={`${QUIET_DANGER} sm:ml-auto`}>{deleting ? 'Eliminando…' : 'Eliminar grabación'}</button>}
      </div>
      <label className="block text-sm font-medium text-slate-800">Posición de reproducción
        <input type="range" min={0} max={Math.max(1, duration)} step={100} value={Math.min(currentTime, duration)} disabled={!ready} onChange={(event) => seek(Number(event.target.value))} className={`mt-2 w-full accent-blue-600 ${FOCUS_RING}`} />
      </label>
      <div className="relative h-6 border-t border-slate-200" role="group" aria-label="Marcadores en la línea de tiempo">
        {ready && manifest.markers.map((marker, index) => {
          const offset = taskOffset + marker.t;
          if (offset < 0 || offset > duration) return null;
          // Interruptions carry their kind as the label; task markers carry the activity title, which stays as written.
          const name = !('label' in marker) ? markerWord(marker.type) : marker.type === 'interruption' ? markerWord(marker.label) : `${markerWord(marker.type)}: ${marker.label}`;
          const label = `${timeLabel(offset)} · ${name}${marker.screen ? ` · ${marker.screen}` : ''}${marker.hitType ? ` · ${markerWord(marker.hitType)}` : ''}`;
          return <button key={index} type="button" title={label} aria-label={label} onClick={() => seek(offset)} style={{ left: `${duration ? offset / duration * 100 : 0}%` }} className={`absolute top-0 h-5 w-2 -translate-x-1/2 rounded-sm ${FOCUS_RING} ${marker.type === 'click' ? 'bg-blue-600' : marker.type === 'finish' ? 'bg-emerald-600' : 'bg-amber-600'}`} />;
        })}
      </div>
      <p className="text-xs text-slate-600">Azul: clic · Verde: fin · Ámbar: inicio, pantalla o abandono</p>
      <p className="text-xs text-slate-600">Puedes pausar y desplazarte dentro del teléfono para explorar el contenido. Durante la reproducción se aplican los desplazamientos grabados.</p>

      {confirming && (
        <Modal title="Eliminar grabación" onClose={() => setConfirming(false)}>
          <p className="text-sm text-slate-700">Vas a eliminar esta grabación. No se puede recuperar.</p>
          <div className="mt-6 flex justify-end gap-2">
            <button type="button" onClick={() => setConfirming(false)} className={QUIET}>Cancelar</button>
            <button type="button" onClick={deleteRecording} className={DANGER}>Eliminar grabación</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
