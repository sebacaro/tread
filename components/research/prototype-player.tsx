'use client';

// Image prototype as a participant uses it: one screen at a time, zones that lead elsewhere.
// Every tap is kept; where the person is follows from the taps alone.
import { useEffect, useRef, useState } from 'react';
import type { AnswerValue, Block } from '@/lib/research/blocks';
import { MAX_CLICKS, replay, targetsOf, type Screen } from '@/lib/research/tasks';
import { useT } from './language';
import { FOCUS_RING, SECONDARY } from './ui';

type Props = { config: Block['config']; value: AnswerValue; onChange: (value: AnswerValue) => void; imageBase: string };

const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;

export function PrototypePlayer({ config, value, onChange, imageBase }: Props) {
  const t = useT();
  // Clicks that no longer fit (the builder changed the screens under the preview) start over.
  const run = replay(config, value.clicks ?? []) ?? replay(config, []);
  if (!run) return <p className="mt-4 rounded-lg border border-dashed border-slate-400 bg-slate-50 px-4 py-6 text-center text-sm text-slate-700">{t('Aún no hay pantallas.')}</p>;
  return <Stage config={config} screen={run.screen} clicks={run.clicks} onChange={onChange} imageBase={imageBase} />;
}

function Stage({ config, screen, clicks, onChange, imageBase }: {
  config: Block['config']; screen: Screen; clicks: NonNullable<ReturnType<typeof replay>>['clicks'];
  onChange: (value: AnswerValue) => void; imageBase: string;
}) {
  const t = useT();
  const [shown, setShown] = useState<{ id: string; portrait: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const keyboard = useRef(false);
  // Milliseconds on the task, adding to what a reload kept.
  const clock = useRef({ before: clicks.at(-1)?.t ?? 0, since: 0 });
  const ready = shown?.id === screen.id;
  const last = clicks.at(-1);

  // The next screens are fetched ahead, so a tap answers at once on a slow connection.
  const next = targetsOf(screen).map((id) => config.screens?.find((item) => item.id === id)?.image).filter(Boolean).join(' ');
  useEffect(() => {
    for (const name of next.split(' ').filter(Boolean)) new Image().src = `${imageBase}/${name}`;
  }, [next, imageBase]);

  function onLoad() {
    const element = image.current!;
    clock.current.since ||= performance.now();
    setShown({ id: screen.id, portrait: element.naturalHeight > element.naturalWidth });
    if (root.current!.getBoundingClientRect().top < 0) root.current!.scrollIntoView({ block: 'start' });
    // The zone that was activated is gone; keep keyboard users on the new screen.
    if (keyboard.current) root.current!.focus({ preventScroll: true });
    keyboard.current = false;
  }

  function click(event: React.MouseEvent) {
    if (!ready || clicks.length >= MAX_CLICKS) return;
    let x: number;
    let y: number;
    if (event.detail === 0) {
      // Enter or Space on a zone: there is no pointer, its centre counts.
      const spot = screen.hotspots.find((item) => item.id === (event.target as HTMLElement).dataset.spot);
      if (!spot) return;
      keyboard.current = true;
      x = spot.x + spot.w / 2;
      y = spot.y + spot.h / 2;
    } else {
      const box = image.current!.getBoundingClientRect();
      x = (event.clientX - box.left) / box.width;
      y = (event.clientY - box.top) / box.height;
    }
    const t = Math.round(clock.current.before + performance.now() - clock.current.since);
    onChange({ clicks: [...clicks.map(({ hit: _hit, ...kept }) => kept), { s: screen.id, x: round(x), y: round(y), t }] });
  }

  return (
    <div ref={root} tabIndex={-1} role="group" aria-label={t('Prototipo, pantalla {name}', { name: screen.name })} className="mt-4 scroll-mt-4 outline-none">
      {failed ? (
        <div role="alert" className="rounded-lg border border-dashed border-slate-400 bg-slate-50 px-4 py-6 text-center text-sm text-slate-700">
          <p>{t('No se pudo cargar la pantalla.')}</p>
          <button type="button" onClick={() => { setFailed(false); setAttempt(attempt + 1); }} className={`${SECONDARY} mt-3`}>{t('Reintentar')}</button>
        </div>
      ) : (
        <div onClick={click} className="relative mx-auto min-h-24 w-fit max-w-full cursor-pointer touch-manipulation overflow-hidden rounded-lg border border-slate-300 select-none [-webkit-touch-callout:none]">
          {/* Never cropped and never height-capped: a long screen scrolls with the page. */}
          <img key={`${screen.id}:${attempt}`} ref={image} src={`${imageBase}/${screen.image}`} alt={screen.imageAlt || t('Pantalla {name}', { name: screen.name })} draggable={false}
            onLoad={onLoad} onError={() => setFailed(true)}
            className={`block h-auto ${shown?.portrait ? 'max-w-full sm:max-w-[min(100%,24rem)]' : 'max-w-full'}`} />
          {ready && screen.hotspots.filter((spot) => spot.target).map((spot) => (
            <button key={spot.id} type="button" data-spot={spot.id}
              aria-label={config.screens?.find((item) => item.id === spot.target)?.name || t('Zona interactiva')}
              style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%`, width: `${spot.w * 100}%`, height: `${spot.h * 100}%` }}
              className={`absolute cursor-pointer touch-manipulation rounded ${FOCUS_RING}`} />
          ))}
          {/* Acknowledges a tap that led nowhere, without pointing at the zones. */}
          {ready && last && !last.hit && last.s === screen.id && (
            <span key={clicks.length} aria-hidden style={{ left: `${last.x * 100}%`, top: `${last.y * 100}%` }}
              className="pointer-events-none absolute h-8 w-8 -translate-x-1/2 -translate-y-1/2 animate-[ping_0.5s_ease-out_forwards] rounded-full border-2 border-slate-700 bg-slate-500/30 motion-reduce:hidden" />
          )}
        </div>
      )}
      <p aria-live="polite" className="sr-only">{ready ? t('Pantalla {name}', { name: screen.name }) : t('Cargando pantalla')}</p>
      {!ready && !failed && <p aria-hidden className="mt-2 text-center text-sm text-slate-600">{t('Cargando pantalla…')}</p>}
      {clicks.length >= MAX_CLICKS && <p role="status" className="mt-2 text-center text-sm text-slate-700">{t('Llegaste al máximo de toques. Termina la tarea para continuar.')}</p>}
    </div>
  );
}
