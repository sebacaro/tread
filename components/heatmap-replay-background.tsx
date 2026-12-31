'use client';

import { useEffect, useRef, useState } from 'react';
import type { Replayer } from 'rrweb';
import type { ReplayManifest } from '@/lib/replay';
import { heatmapReplayTime } from '@/lib/heatmap-replay-time';
import 'rrweb/dist/style.css';

type Events = ConstructorParameters<typeof Replayer>[0];
const UNAVAILABLE = 'No hay una grabación utilizable para esta pantalla. Puede faltar consentimiento, haber vencido o haberse eliminado.';

export function HeatmapReplayBackground({ projectId, screen, version = 0, includeTests = false }: { projectId: string; screen: string; version?: number; includeTests?: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState('Cargando fondo desde la grabación…');
  useEffect(() => {
    const host = hostRef.current!;
    const controller = new AbortController();
    let player: Replayer | undefined;
    let observer: ResizeObserver | undefined;
    let disposed = false;
    const timeout = setTimeout(() => { controller.abort(); if (!disposed) setMessage('La carga del fondo tardó demasiado. Vuelve a seleccionar la pantalla para reintentar.'); }, 30000);
    async function json(url: string) {
      const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      if (response.status === 503) throw new Error('storage');
      if (!response.ok) throw new Error('unavailable');
      return response.json();
    }
    async function load() {
      let storageFailed = false;
      try {
        const { candidates } = await json(`/api/projects/${projectId}/heatmap-background?screen=${encodeURIComponent(screen)}&version=${version}&pruebas=${includeTests ? '1' : '0'}`) as { candidates: { sessionId: string; timestamp: number; offsetMs?: number; scrollTop?: number }[] };
        const { Replayer } = await import('rrweb');
        let totalBytes = 0;
        for (const candidate of candidates.slice(0, 3)) {
          try {
            const endpoint = `/api/projects/${projectId}/sessions/${candidate.sessionId}/replay`;
            const manifest = await json(endpoint) as ReplayManifest;
            const chunks = manifest.chunks.filter(chunk => Date.parse(chunk.firstTs) <= candidate.timestamp + 60000);
            if (!chunks.some(chunk => chunk.hasFullSnapshot) || chunks.length > 64) continue;
            const events: Events = [];
            for (const chunk of chunks) {
              const response = await fetch(`${endpoint}/chunks/${chunk.seq}`, { signal: controller.signal, cache: 'no-store' });
              if (response.status === 503) throw new Error('storage');
              if (!response.ok || !response.body) throw new Error('unavailable');
              const reader = response.body.pipeThrough(new DecompressionStream('gzip')).getReader();
              const parts: Uint8Array[] = [];
              try {
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  totalBytes += value.byteLength;
                  if (totalBytes > 24 * 1048576) throw new Error('limit');
                  parts.push(value);
                }
              } finally { await reader.cancel(); }
              const incoming = JSON.parse(await new Blob(parts as BlobPart[]).text()) as Events;
              if (!Array.isArray(incoming) || incoming.length + events.length > 100000) throw new Error('limit');
              for (const event of incoming) events.push(event);
            }
            if (controller.signal.aborted) return;
            const taskStart = events.find(event => typeof event !== 'string' && event.type === 5 && event.data.tag === 'task-start');
            const localStart = taskStart && typeof taskStart !== 'string' && taskStart.type === 5 ? (taskStart.data.payload as { taskStartedAtLocal?: number }).taskStartedAtLocal : undefined;
            const target = typeof localStart === 'number' && candidate.offsetMs !== undefined ? localStart + candidate.offsetMs : candidate.timestamp;
            const time = heatmapReplayTime(events, screen, target);
            if (time === null) continue;
            player = new Replayer(events, { root: host, showWarning: false, mouseTail: false,
              insertStyleRules: ['.pt-no-capture { display: none !important; }', 'html.rrweb-paused *, html.rrweb-paused *::before, html.rrweb-paused *::after { animation-duration: 0s !important; animation-delay: 0s !important; }', '.rrweb-block { background: #ddd !important; }'],
            });
            // rrweb schedules the initial Meta resize; let it finish before seeking to a later viewport.
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            if (disposed) return;
            const start = player.getMetaData().startTime;
            player.pause(time - start);
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            if (disposed) return;
            const doc = player.iframe.contentDocument;
            const frame = doc?.querySelector<HTMLElement>('#phone') ?? doc?.body;
            const rect = frame?.getBoundingClientRect();
            if (!frame || !rect || rect.width <= 0 || rect.height <= 0 || (frame.dataset.screen && frame.dataset.screen !== screen)) {
              player.destroy(); player = undefined; host.replaceChildren(); continue;
            }
            function resize() {
              if (!player || !rect) return;
              const scale = host.clientWidth / rect.width;
              host.style.height = `${rect.height * scale}px`;
              player.wrapper.style.position = 'absolute';
              player.wrapper.style.transformOrigin = 'top left';
              player.wrapper.style.transform = `scale(${scale}) translate(${-rect.left}px, ${-rect.top}px)`;
              // Desktop recordings can include page chrome outside the tracked #phone frame.
              player.iframe.style.clipPath = `inset(${rect.top}px ${player.iframe.clientWidth - rect.right}px ${player.iframe.clientHeight - rect.bottom}px ${rect.left}px)`;
              player.iframe.style.border = '0';
              player.iframe.tabIndex = -1;
              player.iframe.title = `Fondo grabado de ${screen}`;
              player.iframe.style.pointerEvents = 'none';
              player.wrapper.querySelectorAll('.replayer-mouse, .replayer-mouse-tail').forEach(node => node.remove());
            }
            host.dataset.scrollTop = String(candidate.scrollTop ?? 0);
            observer = new ResizeObserver(resize); observer.observe(host); resize();
            setMessage(''); clearTimeout(timeout); return;
          } catch (error) {
            player?.destroy(); player = undefined; host.replaceChildren();
            storageFailed ||= error instanceof Error && error.message === 'storage';
            if (controller.signal.aborted || totalBytes > 24 * 1048576) break;
          }
        }
        if (!disposed && !controller.signal.aborted) setMessage(storageFailed ? 'El almacenamiento de grabaciones está temporalmente no disponible.' : UNAVAILABLE);
      } catch {
        if (!disposed && !controller.signal.aborted) setMessage('No se pudo cargar el fondo grabado. Vuelve a seleccionar la pantalla para reintentar.');
      } finally { clearTimeout(timeout); }
    }
    void load();
    return () => { disposed = true; controller.abort(); clearTimeout(timeout); observer?.disconnect(); player?.destroy(); host.replaceChildren(); };
  }, [projectId, screen, version, includeTests]);
  return <>
    {message && <p role="status" className="p-6 text-center text-sm text-slate-600">{message}</p>}
    <div inert data-replay-surface ref={hostRef} aria-label={`Fondo grabado de ${screen}`} aria-hidden="true" className="pointer-events-none relative w-full" style={{ position: 'relative', width: '100%', overflow: 'hidden' }} />
  </>;
}
