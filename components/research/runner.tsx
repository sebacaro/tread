'use client';

import { participation } from '@/lib/participation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { answerableBlocks, checkAnswer, isHttpUrl, isTask, variantBlock, type AnswerStatus, type AnswerValue, type Block, type PublicStudy } from '@/lib/research/blocks';
import { route, type Outcome, type StoredAnswer } from '@/lib/research/logic';
import { VARIANT_IDS, type TaskClick, type VariantId } from '@/lib/research/tasks';
import { translate } from '@/lib/research/i18n';
import { deviceKind, inkOn, DEVICES, type Device } from '@/lib/research/settings';
import { BlockView } from './block-view';
import { LanguageContext, useT } from './language';
import { FOCUS_RING, SECONDARY } from './ui';

type Credentials = { sessionId: string; token: string };
type Phase = 'loading' | 'consent' | 'steps' | 'done' | 'already' | 'unavailable';
/** The server applies the rules and says what comes next. */
type Progress = { next: string | null; outcome: Outcome | null };

const BUTTON = `inline-flex min-h-12 w-full touch-manipulation items-center justify-center rounded-lg bg-(--brand,#1d4ed8) px-6 text-base font-semibold text-(--brand-ink,#fff) transition-[filter] hover:brightness-90 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600 sm:w-auto ${FOCUS_RING}`;

/** Survey questions keep Continuar on screen. Tasks and method screens keep the button in the flow. */
export function pinsSurveyActions(type: Block['type']) {
  return type === 'context' || type === 'open_question' || type === 'opinion_scale' || type === 'multiple_choice'
    || type === 'yes_no' || type === 'simple_input' || type === 'legal' || type === 'ranking' || type === 'matrix';
}

class RequestError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}

async function call<T>(url: string, init: { method?: string; token?: string; body?: unknown; keepalive?: boolean } = {}): Promise<T> {
  const response = await fetch(url, {
    method: init.method ?? 'GET',
    keepalive: init.keepalive,
    headers: {
      ...(init.token ? { 'x-session-token': init.token } : {}),
      ...(init.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new RequestError(response.status, data.error ?? '');
  return data as T;
}

function message(error: unknown) {
  if (!(error instanceof RequestError)) return 'No hay conexión. Revisa tu internet e inténtalo de nuevo.';
  if (error.code === 'quota_full') return 'Ya se completó el cupo de participantes de este estudio.';
  if (error.code === 'device_not_allowed') return 'Este estudio no se puede responder desde este dispositivo.';
  if (error.status === 410) return 'Este estudio ya no está aceptando participantes.';
  if (error.status === 404) return 'Este estudio no está disponible.';
  if (error.status === 429) return 'Hay demasiadas solicitudes. Espera un minuto e inténtalo de nuevo.';
  return 'No se pudo completar la acción. Inténtalo de nuevo.';
}

// Storage can be blocked; the only thing lost is resuming after a reload.
const stored = {
  read(key: string): Credentials | null {
    try { return JSON.parse(sessionStorage.getItem(key) ?? 'null'); } catch { return null; }
  },
  write(key: string, value: Credentials | null) {
    try {
      if (value) sessionStorage.setItem(key, JSON.stringify(value));
      else sessionStorage.removeItem(key);
    } catch { /* ignore */ }
  },
};

/**
 * Participant flow. With `preview` nothing is sent to the server. A preview with a slug is the
 * demo guest on the public link: the page looks like the participant's, and nothing is saved.
 */
export function Runner({ slug, isTest = false, preview }: { slug?: string; isTest?: boolean; preview?: PublicStudy }) {
  const [study, setStudy] = useState<PublicStudy | null>(preview ?? null);
  const [phase, setPhase] = useState<Phase>(preview ? 'consent' : 'loading');
  const [index, setIndex] = useState(0);
  const [consent, setConsent] = useState(false);
  const [credentials, setCredentials] = useState<Credentials | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [closed, setClosed] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>('completed');
  const [full, setFull] = useState(false);
  // `auto` only right after finishing: coming back to the page must not bounce the person again.
  const [redirect, setRedirect] = useState<{ url: string; auto: boolean } | null>(null);
  // Preview only: there is no server, so the rules run here.
  const previewAnswers = useRef(new Map<string, StoredAnswer>());
  const key = `research:${slug}${isTest ? ':test' : ''}`;
  // Without a slug this is the builder preview, where the admin session serves the images.
  const imageBase = slug ? `/api/research/public/studies/${slug}/images` : '/api/research/images';

  const finish = useCallback(async (session: Credentials | null, previewOutcome: Outcome = 'completed') => {
    const result: { outcome: Outcome; redirect?: string } = session
      ? await call<{ outcome: Outcome; redirect?: string }>(`/api/research/public/sessions/${session.sessionId}/finish`, { method: 'POST', token: session.token })
      : { outcome: previewOutcome };
    if (session && slug && !preview) participation('research-completed:' + slug, isTest).complete();
    setOutcome(result.outcome);
    if (result.redirect) setRedirect({ url: result.redirect, auto: true });
    setPhase('done');
  }, [slug, isTest, preview]);

  useEffect(() => {
    if (!redirect?.auto) return;
    const timer = setTimeout(() => window.location.assign(redirect.url), REDIRECT_AFTER_MS);
    return () => clearTimeout(timer);
  }, [redirect]);

  useEffect(() => {
    if (preview || !slug) return;
    let cancelled = false;
    (async () => {
      const completed = participation('research-completed:' + slug, isTest);
      if (completed.completed()) { setPhase('already'); return; }
      const saved = stored.read(key);
      if (saved) {
        try {
          const resumed = await call<Progress & { study: PublicStudy; status: string; redirect?: string }>(
            `/api/research/public/sessions/${saved.sessionId}`, { token: saved.token });
          if (cancelled) return;
          setStudy(resumed.study);
          setCredentials(saved);
          if (resumed.status === 'completed') {
            completed.complete();
            setOutcome(resumed.outcome ?? 'completed');
            if (resumed.redirect) setRedirect({ url: resumed.redirect, auto: false });
            setPhase('done');
          } else if (resumed.next) {
            setIndex(answerableBlocks(resumed.study.blocks).findIndex((block) => block.id === resumed.next));
            setPhase('steps');
          } else {
            // Everything answered but not closed.
            await finish(saved);
          }
          return;
        } catch (cause) {
          if (!(cause instanceof RequestError) || ![401, 404].includes(cause.status)) throw cause;
          stored.write(key, null);
        }
      }
      const fresh = await call<{ study: PublicStudy; full?: boolean }>(`/api/research/public/studies/${slug}`);
      if (cancelled) return;
      setStudy(fresh.study);
      setFull(!!fresh.full);
      setPhase('consent');
    })().catch((cause) => {
      if (cancelled) return;
      setError(message(cause));
      // Stopped or unknown studies will not open by retrying.
      setClosed(cause instanceof RequestError && [404, 410].includes(cause.status));
      setPhase('unavailable');
    });
    return () => { cancelled = true; };
  }, [slug, preview, key, isTest, attempt, finish]);

  // The preview follows the settings while the builder is open.
  const look = (preview ?? study)?.look ?? {};
  const language = look.language ?? 'es';
  const t = (text: string, vars?: Record<string, string | number>) => translate(language, text, vars);

  async function guard(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      // Another tab moved this session on: ask the server where it stands.
      if (cause instanceof RequestError && ['session_finished', 'block_out_of_order'].includes(cause.code)) retry();
      else setError(message(cause));
    } finally {
      setBusy(false);
    }
  }

  const steps = study ? answerableBlocks(study.blocks) : [];

  const begin = () => guard(async () => {
    previewAnswers.current.clear();
    let session: Credentials | null = null;
    if (!preview) {
      const created = await call<Credentials & { study: PublicStudy }>(`/api/research/public/studies/${slug}/sessions`, {
        method: 'POST', body: { consent: true, isTest, viewportW: window.innerWidth, viewportH: window.innerHeight },
      });
      session = { sessionId: created.sessionId, token: created.token };
      stored.write(key, session);
      setCredentials(session);
      // The version this session is pinned to.
      setStudy(created.study);
      if (answerableBlocks(created.study.blocks).length) setPhase('steps');
      else await finish(session);
      return;
    }
    if (steps.length) setPhase('steps');
    else await finish(session);
  });

  const answer = (block: Block, status: AnswerStatus, value: AnswerValue | undefined, durationMs: number) => guard(async () => {
    let progress: Progress;
    if (credentials) {
      progress = await call<Progress>(`/api/research/public/sessions/${credentials.sessionId}/responses`, {
        method: 'POST', token: credentials.token, body: { blockId: block.id, status, value, durationMs },
      });
    } else {
      previewAnswers.current.set(block.id, { status, value: checkAnswer(block, status, value)?.value ?? null });
      const walked = route(study!.blocks, previewAnswers.current);
      progress = { next: walked.next?.id ?? null, outcome: walked.outcome };
    }
    if (progress.next) setIndex(steps.findIndex((candidate) => candidate.id === progress.next));
    else await finish(credentials, progress.outcome ?? 'completed');
  });

  const welcome = study?.blocks.find((block) => block.type === 'welcome');
  const thanks = study?.blocks.find((block) => block.type === 'thank_you');
  const current = steps[index];

  function retry() {
    setError('');
    setPhase('loading');
    setAttempt((value) => value + 1);
  }
  // With rules the number of steps depends on the answers, so no count is promised.
  const branching = study?.branching || study?.blocks.some((block) => block.rules?.length);
  const wide = phase === 'steps' && !!current && ['prototype', 'variant_comparison', 'first_click', 'five_second', 'card_sort'].includes(current.type);
  const pin = phase === 'steps' && !!current && pinsSurveyActions(current.type);
  // The builder's preview sits inside a panel; the guest's fills the page like a participant's.
  const embedded = !!preview && !slug;
  const Container = embedded ? 'div' : 'main';
  const done = phase === 'steps' ? index : phase === 'done' ? steps.length : 0;
  // Explains early what the server will enforce; the consent phase only renders in the browser.
  const blocked = phase !== 'consent' || preview ? ''
    : look.devices && !allowedHere(look.devices) ? t('Este estudio se responde desde: {devices}.', { devices: look.devices.map((device) => t(DEVICE_NAMES[device])).join(', ') })
      : full && !isTest ? t('Ya se completó el cupo de participantes de este estudio.') : '';
  const brand = look.color ? { '--brand': look.color, '--brand-ink': inkOn(look.color) } as React.CSSProperties : undefined;

  return (
    <LanguageContext value={language}>
    <div lang={language} style={brand} className={`flex flex-col items-center bg-white text-slate-900 [color-scheme:light] sm:justify-center sm:bg-slate-100 sm:px-4 sm:py-8 ${embedded ? (pin ? 'h-full min-h-0 overflow-hidden' : 'min-h-full flex-1') : pin ? 'h-[100dvh] overflow-hidden' : 'min-h-[100dvh]'}`}>
      <Container className={`flex w-full flex-1 flex-col px-5 py-6 sm:rounded-2xl sm:border sm:border-slate-200 sm:bg-white sm:p-10 sm:shadow-sm ${pin ? `min-h-0 overflow-hidden ${embedded ? '' : 'sm:h-[calc(100dvh-4rem)]'}` : 'sm:flex-none'} ${wide ? 'sm:max-w-5xl' : 'sm:max-w-xl'}`}>
        {isTest && <p className="mb-4 rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-950">{t('Modo de prueba: las respuestas no cuentan en los resultados.')}</p>}
        {preview && slug && <p role="status" className="mb-4 rounded-lg bg-sky-100 px-3 py-2 text-sm text-sky-950">{t('Vista de la cuenta de invitado: puedes recorrer el estudio, pero tus respuestas no se guardan.')}</p>}
        {look.logo && <img src={`${imageBase}/${look.logo}`} alt="Logo" className="mb-6 h-10 w-auto max-w-48 self-start object-contain object-left" />}
        {phase === 'steps' && (
          <div className="mb-6">
            {!branching && <p className="mb-2 text-sm font-medium text-slate-600 tabular-nums">{t('Paso {at} de {total}', { at: index + 1, total: steps.length })}</p>}
            <div role="progressbar" aria-label={t('Avance')} aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done} className="h-1.5 overflow-hidden rounded-full bg-slate-200">
              <div className="h-full w-full origin-left rounded-full bg-(--brand,#1d4ed8) transition-transform duration-300 motion-reduce:transition-none" style={{ transform: `scaleX(${steps.length ? (done + 1) / steps.length : 0})` }} />
            </div>
          </div>
        )}

        {phase === 'already' && <h1 role="status" className="my-auto text-center text-2xl font-semibold">{t('Ya contestaste, gracias por participar')}</h1>}

        {phase === 'loading' && (
          <div role="status" aria-label={t('Cargando estudio')} className="animate-pulse space-y-4 motion-reduce:animate-none">
            <div className="h-8 w-2/3 rounded bg-slate-200" />
            <div className="h-4 w-full rounded bg-slate-200" />
            <div className="h-4 w-4/5 rounded bg-slate-200" />
            <div className="h-12 w-40 rounded-lg bg-slate-200" />
          </div>
        )}

        {phase === 'unavailable' && (
          <div className="my-auto text-center">
            <h1 className="text-xl font-semibold text-balance">{closed ? t('Estudio no disponible') : t('No pudimos abrir el estudio')}</h1>
            <p role="alert" className="mt-2 text-slate-700">{t(error)}</p>
            {!closed && <button type="button" onClick={retry} className={`${SECONDARY} mt-6`}>{t('Reintentar')}</button>}
          </div>
        )}

        {blocked && welcome && (
          <div className="my-auto text-center">
            <h1 className="text-xl font-semibold text-balance break-words">{welcome.title}</h1>
            <p role="status" className="mt-2 text-slate-700">{blocked}</p>
          </div>
        )}

        {phase === 'consent' && !blocked && welcome && (
          <form className="flex flex-1 flex-col" onSubmit={(event) => { event.preventDefault(); void begin(); }}>
            <h1 className="text-2xl font-semibold tracking-tight text-balance break-words sm:text-3xl">{welcome.title}</h1>
            {welcome.description && <p className="mt-3 max-w-prose whitespace-pre-wrap break-words text-slate-700">{welcome.description}</p>}
            {steps.length > 0 && !branching && <p className="mt-3 text-sm text-slate-600">{steps.length === 1 ? t('Es 1 paso.') : t('Son {total} pasos.', { total: steps.length })}</p>}
            <label className="mt-8 flex cursor-pointer items-start gap-3 rounded-lg border border-slate-300 p-4 text-slate-800 has-checked:border-(--brand,#1d4ed8) has-checked:bg-slate-50">
              <input type="checkbox" name="consent" checked={consent} onChange={(event) => setConsent(event.target.checked)} className={`mt-0.5 h-5 w-5 shrink-0 accent-(--brand,#1d4ed8) ${FOCUS_RING}`} />
              <span>{t('Acepto participar y que se registren mis respuestas de forma anónima.')}</span>
            </label>
            <div className="mt-auto pt-8">
              <button type="submit" disabled={!consent || busy} className={BUTTON}>{busy ? t('Comenzando…') : t('Comenzar')}</button>
            </div>
          </form>
        )}

        {phase === 'steps' && current && (
          <Step key={current.id} block={current} session={credentials} isTest={isTest} busy={busy} focusHeading={index > 0} imageBase={imageBase}
            onAnswer={(status, value, duration) => answer(current, status, value, duration)} />
        )}

        {phase === 'done' && (
          <div role="status" className="my-auto text-center">
            <span aria-hidden className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-2xl text-emerald-800">✓</span>
            <h1 className="text-2xl font-semibold tracking-tight text-balance break-words">
              {outcome === 'screened_out' ? t('Gracias por tu interés') : thanks?.title ?? t('Gracias')}
            </h1>
            <p className="mx-auto mt-3 max-w-prose whitespace-pre-wrap break-words text-slate-700">
              {outcome === 'screened_out' ? t('Con tus respuestas, este estudio termina aquí. Puedes cerrar esta ventana.')
                : thanks?.description || (redirect ? t('Tus respuestas quedaron registradas.') : t('Tus respuestas quedaron registradas. Puedes cerrar esta ventana.'))}
            </p>
            {redirect && (
              <div className="mt-6">
                <p className="text-sm break-words text-slate-600">
                  {redirect.auto ? t('Te llevaremos a {host} en unos segundos.', { host: new URL(redirect.url).hostname }) : t('Continúa en {host}.', { host: new URL(redirect.url).hostname })}
                </p>
                <a href={redirect.url} rel="noreferrer" className={`${BUTTON} mt-3`}>{t('Ir ahora')}</a>
              </div>
            )}
          </div>
        )}

        {phase !== 'unavailable' && <p aria-live="polite" className="mt-4 text-sm text-rose-700">{error ? t(error) : ''}</p>}
      </Container>
    </div>
    </LanguageContext>
  );
}

const REDIRECT_AFTER_MS = 4000;
const DEVICE_NAMES: Record<Device, string> = { desktop: 'computador', tablet: 'tablet', mobile: 'teléfono' };
const allowedHere = (devices: Device[]) => {
  const kind = deviceKind(navigator.userAgent, window.innerWidth);
  return DEVICES.some((device) => device === kind && devices.includes(device));
};

/** A first click or a seen image survives a reload, so neither can be tried again. */
const memory = {
  read(key: string | null): AnswerValue {
    try { return key ? JSON.parse(sessionStorage.getItem(key) ?? '{}') : {}; } catch { return {}; }
  },
  write(key: string | null, value: AnswerValue) {
    try { if (key) sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
  },
};

/** Clicks are sent at most this often while the person taps around, well under the rate limit. */
const TASK_INTERVAL = 3000;

/**
 * Keeps the server informed of a task on screen: it hands out the A/B variant and stores the
 * clicks, so an attempt somebody leaves is still counted. Losing one of these sends is harmless.
 */
function useTask(block: Block, session: Credentials | null, clicks: TaskClick[] | undefined) {
  const variant = block.type === 'variant_comparison';
  const active = !!session && isTask(block.type) && (variant || !!block.config.screens);
  const [assigned, setAssigned] = useState<Block['config'] | null>(null);
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(clicks);
  const sent = useRef({ at: 0, count: 0 });
  useEffect(() => { latest.current = clicks; });

  const send = useCallback((keepalive = false) => {
    const pending = latest.current ?? [];
    sent.current = { at: Date.now(), count: pending.length };
    return call<{ config?: Block['config'] }>(`/api/research/public/sessions/${session!.sessionId}/tasks/${block.id}`, {
      method: 'POST', token: session!.token, keepalive, body: pending.length ? { clicks: pending } : {},
    });
  }, [session, block.id]);

  // Once on arrival: marks the attempt as started and, for A/B, gets the variant.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    send().then((result) => { if (!cancelled && result.config) setAssigned(result.config); })
      .catch((cause) => { if (!cancelled && variant) setFailure(message(cause)); });
    return () => { cancelled = true; };
  }, [active, send, variant, attempt]);

  useEffect(() => {
    if (!active || (clicks?.length ?? 0) <= sent.current.count) return;
    const timer = setTimeout(() => void send().catch(() => {}), Math.max(0, sent.current.at + TASK_INTERVAL - Date.now()));
    return () => clearTimeout(timer);
  }, [active, send, clicks]);

  // Closing the tab or switching apps: the last taps go out with the page.
  useEffect(() => {
    if (!active) return;
    const flush = () => {
      if (document.visibilityState === 'hidden' && (latest.current?.length ?? 0) > sent.current.count) void send(true).catch(() => {});
    };
    document.addEventListener('visibilitychange', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', flush);
      window.removeEventListener('pagehide', flush);
    };
  }, [active, send]);

  return { assigned, failure, retry: () => { setFailure(''); setAttempt((value) => value + 1); } };
}

function Step({ block: published, session, isTest, busy, focusHeading, onAnswer, imageBase }: {
  block: Block; session: Credentials | null; isTest: boolean; busy: boolean; focusHeading: boolean; imageBase: string;
  onAnswer: (status: AnswerStatus, value: AnswerValue | undefined, durationMs: number) => void;
}) {
  const t = useT();
  const sessionId = session?.sessionId;
  const memoryKey = sessionId && ['first_click', 'five_second', 'prototype', 'variant_comparison'].includes(published.type)
    ? `research:step:${sessionId}:${published.id}` : null;
  const [draft, setDraft] = useState<AnswerValue>(() => memory.read(memoryKey));
  const change = (value: AnswerValue) => { setDraft(value); memory.write(memoryKey, value); };
  const task = useTask(published, session, draft.clicks);
  // Without a session this is the builder preview, where either variant can be looked at.
  const [previewVariant, setPreviewVariant] = useState<VariantId>('A');
  const isVariant = published.type === 'variant_comparison';
  const block = !isVariant ? published
    : session ? { ...published, config: task.assigned ?? {} } : variantBlock(published, previewVariant);
  const waiting = isVariant && !!session && !task.assigned;
  const startedAt = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    startedAt.current = performance.now();
    // Screen readers and keyboard users land on the new question.
    if (focusHeading) heading.current?.focus();
  }, [focusHeading]);
  const submit = (status: AnswerStatus, value?: AnswerValue) => onAnswer(status, value, Math.round(performance.now() - startedAt.current));

  let src: string | undefined;
  // A study published before the address rule may hold another kind of URL: it is not loaded.
  if (isTask(block.type) && block.config.url && isHttpUrl(block.config.url)) {
    const url = new URL(block.config.url);
    // Tread's tracker stores `ref`, which links its session to this one.
    if (sessionId) url.searchParams.set('ref', sessionId);
    if (isTest || !sessionId) url.searchParams.set('test', '1');
    src = url.toString();
  }

  const value = answerOf(block, draft);
  // The same check the server runs, so the button never offers something it would reject.
  const ready = !waiting && checkAnswer(block, 'completed', value) !== null;
  const goal = !!(block.config.screens && (block.config.hasGoal || block.config.goal));
  const pinned = pinsSurveyActions(block.type);
  const question = (
    <>
      <BlockView block={block} value={draft} onChange={change} shuffle prototype={waiting ? <span /> : src} headingRef={heading}
        imageBase={imageBase} onExpose={() => memory.write(memoryKey, { seen: true })} />
      {waiting && (task.failure ? (
        <div role="alert" className="mt-4 text-sm text-slate-700">
          <p>{t(task.failure)}</p>
          <button type="button" onClick={task.retry} className={`${SECONDARY} mt-3`}>{t('Reintentar')}</button>
        </div>
      ) : <p role="status" className="mt-4 text-sm text-slate-600">{t('Cargando el prototipo…')}</p>)}
    </>
  );
  const blocked = !ready && !waiting && <p className={`${pinned ? '' : 'mt-4'} text-sm text-slate-600`}>{t(hint(block, draft))}</p>;
  const actions = (
    <div className={`${pinned ? 'pt-3' : 'mt-auto pt-8'} flex flex-col-reverse items-center gap-2 sm:flex-row sm:gap-4`}>
      <button type="submit" disabled={busy || !ready} className={BUTTON}>
        {busy ? t('Enviando…') : isTask(block.type) ? t('Ya terminé, continuar') : t('Continuar')}
      </button>
      {/* Giving up is data too, so it is offered even when the task is required. */}
      {goal && (
        <button type="button" disabled={busy || waiting} onClick={() => submit('completed', { ...value, gaveUp: true })}
          className={`min-h-11 rounded-lg px-4 font-medium text-slate-700 underline-offset-4 hover:underline ${FOCUS_RING}`}>
          {t('No logré completarla')}
        </button>
      )}
      {!block.required && !goal && (
        <button type="button" disabled={busy} onClick={() => submit('skipped')} className={`min-h-11 rounded-lg px-4 font-medium text-slate-700 underline-offset-4 hover:underline ${FOCUS_RING}`}>
          {t('Omitir')}
        </button>
      )}
    </div>
  );

  return (
    <form className={`flex flex-1 flex-col ${pinned ? 'min-h-0' : ''}`} noValidate onSubmit={(event) => { event.preventDefault(); if (ready && !busy) submit('completed', value); }}>
      {isVariant && !session && (
        <label className="mb-4 flex items-center gap-2 text-sm font-medium text-slate-700">
          {t('Vista previa de la variante')}
          <select value={previewVariant} onChange={(event) => { setPreviewVariant(event.target.value as VariantId); change({}); }}
            className={`min-h-9 rounded-lg border border-slate-400 bg-white px-2 ${FOCUS_RING}`}>
            {VARIANT_IDS.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>
      )}
      {pinned ? <div data-survey-scroll="" className="min-h-0 flex-1 overflow-y-auto p-1">{question}</div> : question}
      {pinned ? (
        <div data-survey-actions="" className="shrink-0 border-t border-slate-200 bg-white pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {blocked}
          {actions}
        </div>
      ) : <>{blocked}{actions}</>}
    </form>
  );
}

/** What gets sent for what is on screen. */
function answerOf(block: Block, draft: AnswerValue): AnswerValue | undefined {
  switch (block.type) {
    case 'open_question':
    case 'simple_input': return { text: draft.text ?? '' };
    case 'prototype':
    case 'variant_comparison': return block.config.screens ? { clicks: draft.clicks ?? [] } : { confirmed: true };
    case 'legal': return { accepted: draft.accepted === true };
    // The order on screen is an answer even if nothing was moved.
    case 'ranking': return { order: draft.order ?? block.config.options?.map((option) => option.id) };
    case 'context': return undefined;
    default: return draft;
  }
}

function hint(block: Block, draft: AnswerValue) {
  if (block.type === 'simple_input' && draft.text?.trim()) {
    if (block.config.inputType === 'email') return 'Escribe un correo válido, como nombre@example.com.';
    if (block.config.inputType === 'number') return 'Escribe solo un número, como 12 o 3,5.';
  }
  if (block.type === 'matrix') return 'Responde todas las filas para continuar.';
  if (block.type === 'legal') return 'Acepta para continuar.';
  if (block.type === 'first_click') return 'Marca un punto en la imagen para continuar.';
  if (block.type === 'five_second' && !draft.seen) return 'Mira la imagen para continuar.';
  if (block.type === 'tree_test') return 'Recorre las opciones y elige una respuesta.';
  if (block.type === 'card_sort') {
    const names = (draft.groups ?? []).flatMap((group) => group.id || !group.cards.length ? [] : group.name?.trim().toLocaleLowerCase('es') ?? '');
    if (names.some((name) => !name) || new Set(names).size !== names.length) return 'Cada categoría necesita un nombre distinto.';
    return block.required ? 'Clasifica todas las tarjetas para continuar.' : 'Clasifica al menos una tarjeta para continuar.';
  }
  if (block.type === 'multiple_choice' && block.config.options?.some((option) => option.other && draft.choices?.includes(option.id))) {
    return 'Escribe cuál es tu otra respuesta.';
  }
  return 'Responde para continuar.';
}
