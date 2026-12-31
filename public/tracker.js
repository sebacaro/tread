(function () {
  'use strict';

  const script = document.currentScript;
  if (!script) return;

  // Consume moderator credentials before rrweb can snapshot the document URL.
  let invitation = '';
  let sessionCredential = '';
  let moderatorToken = '';
  let reservedSessionId = '';
  const fragment = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (fragment.has('pt_moderator') || fragment.has('pt_session') || fragment.has('pt_invite')) {
    invitation = fragment.get('pt_invite') || '';
    moderatorToken = fragment.get('pt_moderator') || '';
    reservedSessionId = fragment.get('pt_session') || '';
    const originalHash = fragment.get('pt_hash') || '';
    history.replaceState(history.state, '', location.pathname + location.search + (originalHash ? '#' + originalHash : ''));
  }
  const pageLoadAt = Date.now();
  const projectId = script.dataset.projectId || '';
  const token = script.dataset.token || '';
  const studyType = script.dataset.studyType || 'task';
  const apiBase = (script.dataset.apiBase || '').replace(/\/+$/, '');
  // Requests carry cookies only to the same origin. A prototype on another site sends none, and one
  // served by Tread itself sends the visitor's sign-in, so the server can refuse the demo guest.
  const attributionRef = new URLSearchParams(location.search).get('ref');
  const returnTo = new URLSearchParams(location.search).get('return_to');
  // return_to can be typed into any prototype address, so it is followed only to the origin the
  // server allows (PARTICIPANT_RETURN_URL, given in the session answer), without credentials.
  function returnDestination() {
    if (!returnTo) return null;
    const allowed = sessionData && typeof sessionData.returnOrigin === 'string' ? sessionData.returnOrigin : null;
    if (!allowed) return null;
    try {
      const destination = new URL(returnTo);
      if (destination.protocol !== 'http:' && destination.protocol !== 'https:') return null;
      if (destination.username || destination.password || destination.origin !== allowed) return null;
      return destination;
    } catch {
      return null;
    }
  }
  const isTestRun = new URLSearchParams(location.search).get('test') === '1';
  const consentText = 'Acepto que se registren mis interacciones para investigación de producto.';
  const storageKey = 'pt-session:' + projectId;
  try {
    if (invitation) sessionStorage.setItem('pt-invitation:' + projectId, invitation);
    else invitation = sessionStorage.getItem('pt-invitation:' + projectId) || '';
  } catch { /* Invitations still work for this page without storage. */ }
  const completionKey = 'pt-completed:' + projectId;
  function alreadyCompleted() {
    if (isTestRun) return false;
    try { if (localStorage.getItem(completionKey) === '1') return true; } catch {}
    try { return document.cookie.split(';').some(function (part) { return part.trim() === encodeURIComponent(completionKey) + '=1'; }); } catch { return false; }
  }
  function markCompleted() {
    if (isTestRun) return;
    try { localStorage.setItem(completionKey, '1'); } catch {}
    try { document.cookie = encodeURIComponent(completionKey) + '=1; Max-Age=34560000; Path=/; SameSite=Lax'; } catch {}
  }
  if (alreadyCompleted()) {
    const showCompleted = function () {
      const dialog = document.createElement('dialog');
      dialog.setAttribute('aria-label', 'Ya contestaste, gracias por participar');
      dialog.style.cssText = 'max-width:360px;padding:24px;border:0;border-radius:12px;background:#fff;color:#17212b;font:20px system-ui,sans-serif;';
      dialog.textContent = 'Ya contestaste, gracias por participar';
      dialog.addEventListener('cancel', function (event) { event.preventDefault(); });
      document.body.appendChild(dialog);
      dialog.showModal();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showCompleted, { once: true });
    else showCompleted();
    return;
  }

  let sessionId;
  if (!window.TreadKeepalive) {
    window.TreadKeepalive = { origin: 64000, ingestCap: 10000, replayCap: 52000, used: 0 };
  }

  let inactive = false;
  let statusTimer;
  let statusRequest;
  let consented = false;
  let finished = false;
  let pageHiding = false;
  let taskStartedAtLocal = 0;
  let queue = [];
  const mousemoveGrid = new Map();
  let lastSampleAt = 0;
  let mousemoveInterval;
  let startButton;
  let consentInput;
  let replayConsentInput;
  let replayConsent = false;
  let replayRecorder;
  let starting = false;
  let replayAbort;
  let replayStartTimer;
  let replayStartMessage;
  let replayConsentChange;
  let replayWithdrawButton;
  let replayWithdrawInBar = false;
  let participantInput;
  let overlay;
  let sessionReady;
  let sessionData;
  let studyRuntime;
  let studyLoading;
  let sessionDataReady;
  let studyScreenObserver;
  let studyRecordingStatus = 'disabled';
  const hasStudyHint = script.dataset.studyProtocol === '1' || Boolean(reservedSessionId);

  function createSessionId() {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();

    // randomUUID is unavailable on some prototypes served over plain HTTP.
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, function (byte) {
      return byte.toString(16).padStart(2, '0');
    }).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  }

  function currentScreen() {
    const phone = document.querySelector('#phone') || document.body;
    return phone.dataset.screen || location.hash.replace('#', '') || location.pathname;
  }

  function classifyClick(target) {
    const hotspot = target.closest('[data-hotspot]');
    if (hotspot) return { hitType: 'hit', hotspotId: hotspot.dataset.hotspot };
    const stray = target.closest('[data-go],[data-action],[data-filter],[data-jump],a,button,input,select');
    return { hitType: stray ? 'stray' : 'miss' };
  }

  function normalizedCoords(event) {
    const el = document.querySelector('#phone') || document.body;
    const rect = el.getBoundingClientRect();
    // Document clicks outside the frame still have coordinates within 0..1.
    return {
      x: rect.width ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0,
      y: rect.height ? Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) : 0
    };
  }

  // Whether the click hit something that stays at the same distance from the bottom edge on a taller or shorter
  // screen. This only reads the participant's page, and answers no when unsure: a wrong "yes" moves the click.
  function fixedToBottom(target, frame, frameRect) {
    for (let el = target; el && el !== frame && el !== document.body; el = el.parentElement) {
      // getComputedStyle turns top and bottom into pixels; only the computed style map keeps "auto".
      // Firefox and older Safari lack it, so there only a bottom bar is recognised.
      const position = el.computedStyleMap && getComputedStyle(el).position;
      if (position === 'absolute' || position === 'fixed') {
        const styles = el.computedStyleMap();
        const container = el.offsetParent;
        if (String(styles.get('top')) === 'auto' && String(styles.get('bottom')) !== 'auto' &&
          (!container || container === frame || container === document.body || reachesBottom(container, frameRect))) return true;
        continue;
      }
      if (isBottomBar(el, frame, frameRect)) return true;
    }
    return false;
  }

  function reachesBottom(el, frameRect) {
    return Math.abs(el.getBoundingClientRect().bottom - frameRect.bottom) <= 1;
  }

  // A navigation or footer as wide as the frame, flush with its bottom edge and outside any scrolling content.
  function isBottomBar(el, frame, frameRect) {
    const bar = /^(nav|footer)$/i.test(el.tagName) ||
      /^(navigation|contentinfo|tablist|toolbar)$/.test((el.getAttribute && el.getAttribute('role')) || '');
    if (!bar) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < frameRect.width * 0.9 || rect.height >= frameRect.height / 2 || !reachesBottom(el, frameRect)) return false;
    for (let parent = el.parentElement; parent && parent !== frame && parent !== document.body; parent = parent.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return false;
    }
    return true;
  }

  // What the heatmap needs to place this click on a capture of another height: the frame size, how far inner
  // containers were scrolled, and whether it hit something fixed to the bottom.
  function clickLayout(target) {
    const frame = document.querySelector('#phone') || document.body;
    const rect = frame.getBoundingClientRect();
    const layout = { frameW: Math.round(rect.width), frameH: Math.round(rect.height) };
    // A frame taller than the window is a long page, where the bottom edge is not the bottom of the screen.
    if (rect.height <= window.innerHeight + 1 && fixedToBottom(target, frame, rect)) {
      layout.anchor = 'bottom';
      return layout;
    }
    // Without computedStyleMap the anchoring of anything else is unknown: send no layout, so the heatmap draws it
    // by its fraction of the screen.
    if (!target.computedStyleMap) return {};
    let scrollTop = 0;
    for (let el = target; el && el !== frame && el !== document.body; el = el.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(el).overflowY)) scrollTop += el.scrollTop;
    }
    if (scrollTop > 0) layout.scrollTop = Math.round(scrollTop);
    return layout;
  }

  function clickLabel(target) {
    const el = target.closest('[aria-label],button,a');
    return el ? (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  }

  function start(event) {
    if (inactive) return;
    if (starting) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (consented || finished || !consentInput.checked) return;
    replayConsent = replayConsentInput.checked;
    const request = createSession();
    if (!replayConsent && !hasStudyHint) {
      studyRecordingStatus = 'declined';
      activateTask();
      return;
    }

    // A late snapshot cannot recover clicks made before rrweb loaded.
    event.preventDefault();
    event.stopImmediatePropagation();
    starting = true;
    const attempt = new AbortController();
    replayAbort = attempt;
    startButton.setAttribute('aria-busy', 'true');
    replayStartMessage = document.createElement('p');
    replayStartMessage.className = 'pt-no-capture';
    replayStartMessage.setAttribute('role', 'status');
    replayStartMessage.textContent = 'Preparando grabación…';
    replayStartMessage.style.cssText = 'font:inherit;font-size:12px;margin:8px 0;';
    startButton.insertAdjacentElement('beforebegin', replayStartMessage);
    replayConsentChange = function () {
      if (!consentInput.checked) releaseStart('withdrawn');
      else if (!replayConsentInput.checked) withdrawReplay().catch(function () {
        console.warn('[Tread replay] withdrawal_failed');
      });
    };
    consentInput.addEventListener('change', replayConsentChange);
    replayConsentInput.addEventListener('change', replayConsentChange);
    // Download during the POST, but execute only after the server authorizes replay.
    ['/replay.js', '/vendor/rrweb-record.min.js'].forEach(function (path) {
      const preload = document.createElement('link');
      preload.rel = 'preload';
      preload.as = 'script';
      preload.href = apiBase + path;
      document.head.appendChild(preload);
    });
    replayStartTimer = setTimeout(function () { releaseStart('timeout'); }, 15000);
    request.then(function (data) {
      if (!starting || replayAbort !== attempt) return;
      if (!data) { releaseStart('session_error'); return; }
      if (!replayConsent) { releaseStart('declined'); return; }
      if (!replayConsentInput.checked) { releaseStart('withdrawn'); return; }
      if (!data.replay || !data.replay.enabled) { releaseStart(data.session && data.session.replayDeletedAt ? 'withdrawn' : 'disabled'); return; }
      return loadReplay(data.replay, attempt.signal).then(function (recorder) {
        if (!starting || replayAbort !== attempt) { if (recorder) recorder.stop({ discard: true }); return; }
        replayRecorder = recorder;
        releaseStart(recorder ? 'ready' : 'unsupported');
      });
    }).catch(function () { if (replayAbort === attempt) releaseStart('load_error'); });
  }

  function disableStudy() {
    if (inactive) return;
    inactive = true;
    finished = true;
    consented = false;
    starting = false;
    queue = [];
    mousemoveGrid.clear();
    clearInterval(statusTimer);
    clearInterval(mousemoveInterval);
    clearTimeout(replayStartTimer);
    if (replayAbort) replayAbort.abort();
    if (studyScreenObserver) studyScreenObserver.disconnect();
    if (studyRuntime) studyRuntime.destroy();
    if (replayRecorder) Promise.resolve(replayRecorder.stop({ discard: true })).catch(function () {});
    if (overlay) overlay.remove();
    if (replayStartMessage) replayStartMessage.remove();
    console.warn('[Tread] Estudio no disponible.');
  }

  function checkStatus() {
    if (statusRequest) return statusRequest;
    statusRequest = fetch(apiBase + '/api/ingest?projectId=' + encodeURIComponent(projectId), {
      method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { 'x-project-token': token, 'x-session-credential': sessionCredential }
    }).then(function (response) {
      if (!response.ok) return null;
      return response.json();
    }).then(function (data) {
      if (!data || data.status !== 'active') { disableStudy(); return false; }
      return !inactive;
    }).catch(function () { disableStudy(); return false; });
    return statusRequest;
  }

  function createSession() {
    if (!sessionCredential && window.crypto && window.crypto.getRandomValues) {
      try { sessionCredential = sessionStorage.getItem('pt-credential:' + projectId + ':' + sessionId) || ''; } catch {}
      if (!sessionCredential) {
        const bytes = new Uint8Array(32);
        window.crypto.getRandomValues(bytes);
        sessionCredential = Array.from(bytes, function (byte) { return byte.toString(16).padStart(2, '0'); }).join('');
        try { sessionStorage.setItem('pt-credential:' + projectId + ':' + sessionId, sessionCredential); } catch {}
      }
    }
    const response = fetch(apiBase + '/api/sessions', {
      method: 'POST',
      keepalive: true,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'x-project-token': token, 'x-session-credential': sessionCredential },
      body: JSON.stringify({
        sessionId: sessionId,
        consent: true,
        replayConsent: replayConsent,
        invitation: invitation || undefined,
        participant: participantInput ? participantInput.value.trim() : '',
        pageLoadAt: pageLoadAt,
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        moderatorToken: moderatorToken || undefined,
        isTest: isTestRun
      })
    }).then(function (response) {
      if (response.status === 401 || response.status === 403) disableStudy();
      return response.ok ? response.json() : null;
    }).catch(function () {
      // Session creation must never block the prototype.
      return null;
    });
    sessionDataReady = response;
    response.then(function (data) {
      if (data && replayConsent && !data.replay.enabled) {
        const notice = document.createElement('p');
        notice.setAttribute('role', 'status');
        notice.textContent = 'Puedes continuar; esta sesión no se grabará.';
        (document.getElementById('pt-panel') || document.body).appendChild(notice);
      }
      sessionData = data; maybeStartStudy(); });
    sessionReady = response.then(Boolean);
    return response;
  }

  function releaseStart(status) {
    if (!starting) return;
    starting = false;
    clearTimeout(replayStartTimer);
    replayStartMessage.remove();
    consentInput.removeEventListener('change', replayConsentChange);
    replayConsentInput.removeEventListener('change', replayConsentChange);
    startButton.removeAttribute('aria-busy');
    const canStart = consentInput.checked && !startButton.disabled;
    if (status === 'ready' && !replayConsentInput.checked) status = 'withdrawn';
    if (status !== 'ready' || !canStart) {
      replayAbort.abort();
      if (replayRecorder) replayRecorder.stop({ discard: true });
      replayRecorder = null;
    }
    if (!canStart) return;
    if (status !== 'ready' && status !== 'disabled' && status !== 'withdrawn' && status !== 'declined') {
      console.warn('[Tread replay] recording_not_started');
    }
    studyRecordingStatus = status;
    activateTask(status);
    if (replayRecorder) showReplayWithdraw();
    if (!overlay && !pageHiding && status !== 'finished_before_ready') startButton.click();
  }

  function activateTask(replayStatus) {
    if (inactive) return;
    consented = true;
    taskStartedAtLocal = Date.now();
    try {
      const taskKey = 'pt-task-start:' + sessionId;
      const saved = Number(sessionStorage.getItem(taskKey));
      if (saved > 0 && Number.isFinite(saved) && saved <= taskStartedAtLocal) taskStartedAtLocal = saved;
      else sessionStorage.setItem(taskKey, String(taskStartedAtLocal));
    } catch {
      // Keep the local clock when storage is unavailable.
    }
    if (replayRecorder) replayRecorder.markTaskStart(taskStartedAtLocal);
    mousemoveInterval = setInterval(function () {
      if (!consented || finished || !mousemoveGrid.size) return;
      flushMousemoveGrid();
      send(true);
    }, 5000);
    const startEvent = { type: 'start', screen: currentScreen(), t: Date.now() - taskStartedAtLocal };
    if (attributionRef !== null) startEvent.ref = attributionRef;
    if (replayStatus) startEvent.replayStatus = replayStatus;
    queue.push(startEvent);
    if (overlay) overlay.remove();
    maybeStartStudy();
  }

  function payloadBytes(text) {
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(text).length;
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) { bytes += 4; i += 1; }
      else bytes += 3;
    }
    return bytes;
  }

  function sendViaFetch(payload, attempt = 0) {
    if (inactive) return Promise.resolve();
    const reserved = pageHiding ? payloadBytes(payload) : 0;
    return fetch(apiBase + '/api/ingest', {
      method: 'POST',
      body: payload,
      keepalive: true,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'x-project-token': token, 'x-session-credential': sessionCredential }
    }).then(function (response) {
      if (response.status === 401 || response.status === 403) { disableStudy(); return; }
      if (response.status === 429 && attempt < 3 && !pageHiding) {
        return new Promise(function (resolve) {
          setTimeout(function () {
            resolve(pageHiding ? undefined : sendViaFetch(payload, attempt + 1));
          }, 2 ** attempt * 1000);
        });
      }
    }).catch(function () {
      // Network failures are best-effort; only HTTP 429 receives retries.
    }).then(function (result) {
      if (reserved) window.TreadKeepalive.used = Math.max(0, window.TreadKeepalive.used - reserved);
      return result;
    });
  }

  function ingestPayload(events) {
    return JSON.stringify({ sessionId: sessionId, events: events });
  }

  function trimPagehideQueue() {
    const cap = window.TreadKeepalive.ingestCap;
    function size() { return payloadBytes(ingestPayload(queue)); }
    if (!queue.length || size() <= cap) return;
    for (let i = queue.length - 1; i >= 0 && size() > cap; i--) {
      if (queue[i].type === 'mousemove' || queue[i].type === 'scroll') queue.splice(i, 1);
    }
    for (let i = 0; i < queue.length && size() > cap; ) {
      if (queue[i].type === 'abandon' || queue[i].type === 'finish') { i += 1; continue; }
      queue.splice(i, 1);
    }
  }

  function send(immediate) {
    if (inactive || !queue.length || (!immediate && queue.length < 10)) return;
    const payload = ingestPayload(queue);
    queue = [];

    // Keep the token header and wait for the session FK before sending events.
    return sessionReady.then(function (ready) {
      if (ready) return sendViaFetch(payload);
    });
  }

  function flushMousemoveGrid() {
    const t = Date.now() - taskStartedAtLocal;
    mousemoveGrid.forEach(function (cells, screen) {
      cells.forEach(function (count, key) {
        const coords = key.split(',').map(Number);
        queue.push({ type: 'mousemove', screen: screen, gridX: coords[0], gridY: coords[1], count: count, t: t });
      });
    });
    mousemoveGrid.clear();
  }

  function finish() {
    if (studyRuntime) return studyRuntime.finishStudy();
    if (hasStudyHint || (sessionData && sessionData.study)) {
      return Promise.resolve(sessionDataReady).then(function () { return maybeStartStudy(); }).then(function () {
        if (!studyRuntime) throw new Error('No se pudo iniciar el estudio. Reintenta antes de terminar.');
        return studyRuntime.finishStudy();
      });
    }
    if (starting) releaseStart('finished_before_ready');
    if (!consented || finished) return;
    finished = true;
    markCompleted();
    clearInterval(mousemoveInterval);
    flushMousemoveGrid();
    const screen = currentScreen();
    const t = Date.now() - taskStartedAtLocal;
    queue.push({ type: 'finish', screen: screen, t: t });
    const sent = send(true);
    if (replayRecorder) setTimeout(function () { replayRecorder.stop({ discard: false, keepalive: false }); }, 0);
    if (returnTo) {
      sent.then(function () {
        // Checked once the session answer says which origin participants may return to.
        const destination = returnDestination();
        if (!destination || pageHiding) return;
        destination.searchParams.set('screen', screen);
        destination.searchParams.set('t', String(t));
        location.href = destination.toString();
      });
    }
  }

  function reportReplayError(info) {
    try {
      const failure = { type: 'replay_error', screen: currentScreen(), t: taskStartedAtLocal ? Date.now() - taskStartedAtLocal : 0 };
      failure.replayError = String((info && info.reason) || 'unknown').slice(0, 60);
      if (info && Number.isFinite(Number(info.status)) && Number(info.status) > 0) failure.replayHttpStatus = Number(info.status);
      if (info && Number.isFinite(Number(info.seq))) failure.replaySeq = Number(info.seq);
      queue.push(failure);
      send(true);
    } catch {
      // Reporting must never break the study.
    }
  }

  function loadReplay(config, signal) {
    return new Promise(function (resolve, reject) {
      const replayScript = document.createElement('script');
      replayScript.src = apiBase + '/replay.js';
      replayScript.onerror = function () { reject(new Error('load_error')); };
      replayScript.onload = function () {
        if (signal.aborted) { resolve(null); return; }
        Promise.resolve().then(function () {
          return window.PrototypeReplay.start(Object.assign({}, config, {
            apiBase: apiBase, token: token, sessionCredential: sessionCredential, sessionId: sessionId, signal: signal,
            onStatusChange: function (status, info) { studyRecordingStatus = status; if (status === 'error') reportReplayError(info); if (studyRuntime) studyRuntime.setRecordingStatus(status); }
          }));
        }).then(resolve, reject);
      };
      document.head.appendChild(replayScript);
    });
  }

  function showReplayWithdraw() {
    // Con el panel del estudio, el retiro vive dentro de su barra y no flota sobre el prototipo.
    if (sessionData && sessionData.study) {
      replayWithdrawInBar = true;
      if (studyRuntime) studyRuntime.setRecordingStatus(studyRecordingStatus);
      return;
    }
    replayWithdrawButton = document.createElement('button');
    replayWithdrawButton.type = 'button';
    replayWithdrawButton.className = 'pt-no-capture';
    replayWithdrawButton.textContent = 'Dejar de grabar y continuar';
    replayWithdrawButton.title = 'El estudio sigue, solo se deja de grabar tu pantalla.';
    replayWithdrawButton.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;padding:8px 12px;background:#fff;color:#17212b;border:1px solid #88929c;border-radius:6px;font:14px system-ui;';
    replayWithdrawButton.addEventListener('click', function () {
      replayWithdrawButton.disabled = true;
      withdrawReplay().then(function () {
        replayWithdrawButton.remove();
      }).catch(function () {
        replayWithdrawButton.textContent = 'Reintentar retiro de grabación';
        replayWithdrawButton.disabled = false;
      });
    });
    document.body.appendChild(replayWithdrawButton);
  }

  function withdrawReplay() {
    replayConsent = false;
    studyRecordingStatus = 'withdrawn';
    if (studyRuntime) studyRuntime.setRecordingStatus('withdrawn');
    if (starting) releaseStart('withdrawn');
    if (replayRecorder) replayRecorder.stop({ discard: true });
    return sessionReady.then(function (ready) {
      if (!ready) return;
      return fetch(apiBase + '/api/replay/withdraw', {
        method: 'POST', keepalive: true, credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-project-token': token, 'x-session-credential': sessionCredential },
        body: JSON.stringify({ sessionId: sessionId })
      }).then(function (response) {
        if (!response.ok) throw new Error('withdraw failed');
      });
    });
  }

  function studyCommand(body, privileged) {
    if (inactive) return Promise.resolve({ study: sessionData.study });
    const headers = { 'Content-Type': 'application/json', 'x-project-token': token, 'x-session-credential': sessionCredential };
    if (moderatorToken) headers['x-moderator-token'] = moderatorToken;
    if (privileged && moderatorToken) headers.Authorization = 'Bearer ' + moderatorToken;
    return fetch(apiBase + '/api/sessions/' + encodeURIComponent(sessionId) + '/tasks', {
      method: 'POST', credentials: 'same-origin', keepalive: true, headers: headers, body: JSON.stringify(body)
    }).then(async function (response) {
      if (response.status === 401 || response.status === 403) { disableStudy(); return { study: sessionData.study }; }
      const data = await response.json();
      if (!response.ok) { const error = new Error(data.error || 'No se pudo guardar la actividad'); error.status = response.status; throw error; }
      return data;
    });
  }

  function maybeStartStudy() {
    if (inactive || !consented || !sessionData || !sessionData.study || studyRuntime) return studyLoading;
    if (studyLoading) return studyLoading;
    studyLoading = new Promise(function (resolve, reject) {
      if (window.PrototypeStudy) { resolve(); return; }
      const asset = document.createElement('script');
      asset.src = apiBase + '/study.js?v=6';
      asset.onload = resolve;
      asset.onerror = function () { reject(new Error('No se pudo cargar el control de actividades')); };
      document.head.appendChild(asset);
    }).then(function () {
      if (inactive) return;
      studyRuntime = window.PrototypeStudy.create({
        progress: sessionData.study, moderatorToken: moderatorToken, recordingStatus: studyRecordingStatus,
        withdrawReplay: withdrawReplay, canWithdraw: function () { return replayWithdrawInBar; },
        elapsed: function () { return Date.now() - taskStartedAtLocal; }, send: studyCommand,
        onTaskStart: function (detail) {
          if (typeof window.PrototypeTracker.onTaskStart === 'function') window.PrototypeTracker.onTaskStart(detail);
          window.dispatchEvent(new CustomEvent('tread:taskstart', { detail: detail }));
          // The prototype's hook may change data-screen synchronously.
          Promise.resolve().then(observeScreen);
        },
        finishRecording: async function () {
          markCompleted();
          finished = true;
          clearInterval(mousemoveInterval);
          if (studyScreenObserver) studyScreenObserver.disconnect();
          flushMousemoveGrid();
          await send(true);
          if (replayRecorder) await replayRecorder.stop({ discard: false, keepalive: false });
          // A failed recording must not stop the participant from closing the study; the cause is reported as a replay_error event.
          if (studyRecordingStatus === 'error') console.warn('[Tread replay] study_closed_without_full_recording');
          try { sessionStorage.removeItem(storageKey); sessionStorage.removeItem('pt-moderator:' + projectId + ':' + sessionId); } catch { /* Storage is optional. */ }
          window.dispatchEvent(new CustomEvent('tread:studyfinish'));
          const destination = returnDestination();
          if (destination) {
            destination.searchParams.set('screen', currentScreen());
            destination.searchParams.set('t', String(Date.now() - taskStartedAtLocal));
            location.href = destination.toString();
          }
        }
      });
      if (sessionData.study.status === 'completed') { markCompleted(); finished = true; clearInterval(mousemoveInterval); return; }
      const phone = document.querySelector('#phone') || document.body;
      studyScreenObserver = new MutationObserver(observeScreen);
      studyScreenObserver.observe(phone, { attributes: true, attributeFilter: ['data-screen'] });
      window.addEventListener('hashchange', observeScreen);
      window.addEventListener('popstate', observeScreen);
      if (sessionData.study.status !== 'completed' && sessionData.study.tasks.some(function (task) { return task.status === 'interrupted' || task.status === 'active'; })) {
        return studyRuntime.resume();
      }
    }).catch(function () {
      console.warn('[Tread study] request failed');
      studyLoading = null;
    });
    return studyLoading;
  }

  function observeScreen() {
    if (studyRuntime) studyRuntime.observe({ type: 'screen', value: currentScreen() }).catch(function () {});
  }

  function runtimeOperation(name, argument) {
    if (!studyRuntime) return Promise.reject(new Error('Espera al inicio consentido del estudio.'));
    return studyRuntime[name](argument);
  }
  window.PrototypeTracker = {
    finish: finish, finishStudy: finish, withdrawReplay: withdrawReplay,
    startTask: function (id) { return runtimeOperation('startTask', id); },
    endTask: function (result) { return runtimeOperation('endTask', result); },
    continueTask: function () { return runtimeOperation('continueTask'); },
    observeTask: function (condition) { return runtimeOperation('observe', condition); },
    getStudyProgress: function () { return studyRuntime ? studyRuntime.getProgress() : null; }
  };

  document.addEventListener('mousemove', function (event) {
    if (!consented || finished) return;
    const now = Date.now();
    if (now - lastSampleAt < 175) return;
    lastSampleAt = now;

    const coords = normalizedCoords(event);
    const gridX = Math.min(19, Math.floor(coords.x * 20));
    const gridY = Math.min(19, Math.floor(coords.y * 20));
    const screen = currentScreen();
    if (!mousemoveGrid.has(screen)) mousemoveGrid.set(screen, new Map());
    const cells = mousemoveGrid.get(screen);
    const key = gridX + ',' + gridY;
    cells.set(key, (cells.get(key) || 0) + 1);
  });

  document.addEventListener('click', function (event) {
    const target = event.target.nodeType === 1 ? event.target : event.target.parentElement;
    if (!target) return;

    // Capture Start before the prototype hides its brief; it is not a task click.
    if (startButton && startButton.contains(target)) {
      start(event);
      return;
    }
    if (!consented || finished || target.closest('.pt-no-capture')) return;

    const classification = classifyClick(target);
    const coords = normalizedCoords(event);
    queue.push(Object.assign(clickLayout(target), {
      type: 'click',
      hitType: classification.hitType,
      hotspotId: classification.hotspotId,
      screen: currentScreen(),
      x: coords.x,
      y: coords.y,
      t: Date.now() - taskStartedAtLocal,
      label: clickLabel(target)
    }));

    if (studyRuntime && classification.hotspotId) studyRuntime.observe({ type: 'hotspot', value: classification.hotspotId }).catch(function () {});

    if ((!studyRuntime && !hasStudyHint && studyType === 'first_click') || target.closest('.stop-hand,[data-action="stop-session"]')) {
      finish();
    } else {
      send(false);
    }
  }, { capture: true });

  window.addEventListener('pagehide', function () {
    if (inactive) return;
    pageHiding = true;
    if (starting) releaseStart('pagehide');
    clearInterval(mousemoveInterval);
    flushMousemoveGrid();
    if (studyRuntime && !finished) studyRuntime.suspend().catch(function () {});
    if (consented && !finished && !studyRuntime && !hasStudyHint) {
      queue.push({ type: 'abandon', screen: currentScreen(), t: Date.now() - taskStartedAtLocal });
    }
    trimPagehideQueue();
    if (queue.length) window.TreadKeepalive.used += payloadBytes(ingestPayload(queue));
    send(true);
    if (replayRecorder) replayRecorder.stop({ discard: false, keepalive: true });
  });

  function createConsent(id, copy) {
    const label = document.createElement('label');
    label.style.cssText = 'display:flex;align-items:flex-start;gap:8px;margin:16px 0;font-size:14px;line-height:1.5;text-align:left;';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.id = id;
    if (id === 'pt-consent') consentInput = input;
    else replayConsentInput = input;
    input.style.cssText = 'flex:none;margin:4px 0 0;';
    const text = document.createElement('span');
    text.textContent = copy;
    label.appendChild(input);
    label.appendChild(text);
    return label;
  }

  function catalogIds(attribute) {
    const ids = [];
    for (const element of document.querySelectorAll('[' + attribute + ']')) {
      const id = element.getAttribute(attribute);
      if (id && id.length <= 80 && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id) && !ids.includes(id)) ids.push(id);
      if (ids.length === 100) break;
    }
    return ids;
  }

  function initialize() {
    try {
      sessionId = reservedSessionId || sessionStorage.getItem(storageKey);
      if (reservedSessionId) sessionStorage.setItem(storageKey, reservedSessionId);
      if (moderatorToken) sessionStorage.setItem('pt-moderator:' + projectId + ':' + sessionId, moderatorToken);
      else if (sessionId) moderatorToken = sessionStorage.getItem('pt-moderator:' + projectId + ':' + sessionId) || '';
    } catch {
      // Private browsing or file:// may deny access to sessionStorage.
    }

    if (!sessionId && reservedSessionId) sessionId = reservedSessionId;

    if (!sessionId) {
      sessionId = createSessionId();
      try {
        sessionStorage.setItem(storageKey, sessionId);
      } catch {
        // Keep the identifier in memory when storage is unavailable.
      }
    }


    const screens = catalogIds('data-screen');
    const hotspots = catalogIds('data-hotspot');
    fetch(apiBase + '/api/ingest', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'x-project-token': token, 'x-session-credential': sessionCredential },
      body: JSON.stringify({ type: 'screen_catalog', screens: screens, hotspots: hotspots }), keepalive: true,
    }).catch(function () {});
    startButton = document.getElementById('briefStart');
    if (startButton) {
      consentInput = document.getElementById('pt-consent');
      const nativeConsent = Boolean(consentInput);
      if (!consentInput) {
        startButton.insertAdjacentElement('beforebegin', createConsent('pt-consent', consentText));
        startButton.disabled = !consentInput.checked;
        consentInput.addEventListener('change', function () {
          startButton.disabled = !consentInput.checked;
        });
      }
      replayConsentInput = document.getElementById('pt-replay-consent');
      if (!replayConsentInput) {
        const consentLabel = consentInput.labels?.[0];
        const anchor = consentLabel || startButton;
        const replayLabel = createConsent('pt-replay-consent', 'Acepto que se grabe la pantalla de este prototipo durante la sesión (sin audio ni cámara) para revisión del equipo.');
        if (nativeConsent && consentLabel) {
          const labelStyle = getComputedStyle(consentLabel);
          for (const property of ['fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'color', 'gap', 'alignItems', 'marginTop', 'marginBottom']) {
            replayLabel.style[property] = labelStyle[property];
          }
          const inputStyle = getComputedStyle(consentInput);
          for (const property of ['width', 'height', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft', 'accentColor']) {
            replayConsentInput.style[property] = inputStyle[property];
          }
        }
        anchor.insertAdjacentElement(consentLabel ? 'afterend' : 'beforebegin', replayLabel);
      }
      participantInput = document.getElementById('briefId');
      // Block the alias only: blocking its container loses layout and hide mutations in replay.
      if (participantInput) participantInput.classList.add('pt-no-capture');
      return;
    }

    overlay = document.createElement('div');
    overlay.id = 'pt-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'pt-title');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;overflow:auto;padding:24px;box-sizing:border-box;background:rgba(0,0,0,.65);color:#17212b;font-family:system-ui,sans-serif;';
    const panel = document.createElement('div');
    panel.style.cssText = 'width:100%;max-width:360px;max-height:100%;overflow:auto;box-sizing:border-box;padding:24px;border-radius:12px;background:#fff;';
    const title = document.createElement('h2');
    title.id = 'pt-title';
    title.textContent = 'Antes de comenzar';
    title.style.cssText = 'margin:0 0 16px;font-size:20px;';
    participantInput = document.createElement('input');
    participantInput.type = 'text';
    participantInput.className = 'pt-no-capture';
    participantInput.placeholder = 'Alias o nombre (opcional)';
    participantInput.setAttribute('aria-label', 'Alias o nombre (opcional)');
    participantInput.style.cssText = 'width:100%;box-sizing:border-box;padding:12px;border:1px solid #88929c;border-radius:6px;font:inherit;';
    const consentLabel = createConsent('pt-consent', consentText);
    const replayConsentLabel = createConsent('pt-replay-consent', 'Acepto que se grabe la pantalla de este prototipo durante la sesión (sin audio ni cámara) para revisión del equipo.');
    startButton = document.createElement('button');
    startButton.type = 'button';
    startButton.textContent = 'Comenzar';
    startButton.disabled = true;
    startButton.style.cssText = 'width:100%;padding:12px;font:inherit;';
    consentInput.addEventListener('change', function () {
      startButton.disabled = !consentInput.checked;
    });
    panel.appendChild(title);
    panel.appendChild(participantInput);
    panel.appendChild(consentLabel);
    panel.appendChild(replayConsentLabel);
    panel.appendChild(startButton);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    participantInput.focus();
  }

  function initializeActiveStudy() {
    checkStatus().then(function (active) {
      if (!active) return;
      initialize();
      // shortcut: remote closure is detected within 60 seconds, use push if instant closure becomes necessary.
      statusTimer = setInterval(function () { statusRequest = null; checkStatus(); }, 60000);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeActiveStudy, { once: true });
  } else {
    initializeActiveStudy();
  }
})();
