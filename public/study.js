(function () {
  'use strict';

  function create(config) {
    let destroyed = false;
    let progress = config.progress;
    let pending = null;
    let busy = false;
    let message = '';
    let moderatorOpen = false;
    let expanded = true;
    let moderator = null;
    let recordingStatus = config.recordingStatus || 'disabled';
    let withdrawBusy = false;
    let withdrawFailed = false;
    let finished = progress.status === 'completed';
    let awaitingContinue = false;
    let completionDialog = null;
    const root = document.createElement('section');
    root.className = 'pt-no-capture';
    root.setAttribute('data-pt-study-controls', '');
    root.setAttribute('aria-label', 'Actividades del estudio');
    root.style.cssText = 'position:relative;z-index:2147483646;width:320px;max-width:100%;padding:20px;background:#fff;color:#17212b;border:1px solid #cbd5e1;border-radius:12px;font:14px/1.5 system-ui;box-sizing:border-box;';
    const prototype = document.getElementById('phone');
    const scrim = document.createElement('div');
    scrim.className = 'pt-no-capture';
    scrim.setAttribute('data-pt-study-scrim', '');
    scrim.setAttribute('aria-hidden', 'true');
    scrim.style.cssText = 'position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,.5);pointer-events:auto;';
    document.body.appendChild(scrim);
    const prototypeWasInert = prototype ? prototype.inert : false;
    let layout, layoutStyles;
    if (prototype && prototype.parentNode) {
      // Reserve space beside the frame; fixed panels cover the app on smaller windows.
      layout = document.createElement('div');
      layout.className = 'pt-study-layout';
      layoutStyles = document.createElement('style');
      layoutStyles.textContent = '.pt-study-layout{display:grid;grid-template-columns:minmax(0,auto) 320px;align-items:start;gap:24px;width:max-content;max-width:100%}.pt-study-layout>[data-pt-study-controls]{position:sticky!important;top:16px;max-height:calc(100dvh - 32px);overflow:auto}[data-pt-study-toggle]{display:none}[data-pt-study-bar]{display:flex;justify-content:flex-end;margin:0 0 6px}[data-pt-withdraw]{padding:4px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;color:#17212b;font:12px/1.2 system-ui;cursor:pointer}[data-pt-withdraw]:disabled{opacity:.6;cursor:default}[data-pt-study-controls] [data-pt-hint]{display:block!important;flex-basis:100%;margin:8px 0 0!important;color:#475569;font-size:13px!important}[data-pt-study-actions]{flex-wrap:wrap}[data-pt-study-controls] button[data-pt-primary]{background:#1d4ed8!important;border-color:#1d4ed8!important;color:#fff!important;font-weight:600}@media(max-width:800px){.pt-study-layout{display:flex;flex-direction:column;align-items:center;gap:0;width:100%;height:100vh;height:100dvh;overflow:hidden}.pt-study-layout>[data-pt-study-controls]{flex:none}.pt-study-layout>#phone{flex:1 1 0;min-height:0;height:auto!important}.pt-study-layout>[data-pt-study-controls]{position:sticky!important;top:0!important;order:-1;width:100%!important;max-height:85dvh!important;overflow:auto!important;padding:0 12px 10px!important;border-radius:0!important;border:0!important;border-bottom:1px solid #cbd5e1!important;box-shadow:none!important}[data-pt-study-bar]{display:flex!important;align-items:stretch;justify-content:flex-start;width:calc(100% + 24px);margin:0 -12px 6px;background:#17212b}[data-pt-study-toggle]{display:flex!important;align-items:center;justify-content:space-between;gap:8px;flex:1 1 auto;min-width:0;width:auto;min-height:34px;margin:0;padding:6px 14px;border:0;border-radius:0;background:transparent;color:#fff;font:600 13px/1.2 system-ui;cursor:pointer;text-align:left}[data-pt-study-controls] [data-pt-study-bar] [data-pt-withdraw]{display:block!important;flex:none;align-self:center;width:auto!important;min-height:26px!important;margin:0 8px 0 0!important;padding:3px 10px!important;border:1px solid rgba(255,255,255,.45)!important;border-radius:6px!important;background:rgba(255,255,255,.14)!important;color:#fff!important;font:600 12px/1.2 system-ui!important;white-space:nowrap}[data-pt-study-toggle]>span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}[data-pt-study-controls][data-pt-collapsed=true]{padding:0!important}[data-pt-study-controls][data-pt-collapsed=true]>[data-pt-study-bar]{margin:0;width:100%}[data-pt-study-controls][data-pt-collapsed=true]>:not([data-pt-study-bar]){display:none!important}[data-pt-study-controls]>[data-pt-meta]{display:none!important}[data-pt-study-controls]>strong{display:block;font-size:15px!important;margin:4px 0!important}[data-pt-study-controls] button:not([data-pt-study-toggle]){min-height:36px!important;padding:6px 12px!important;margin:6px 6px 0 0!important}[data-pt-study-controls]>p{margin:4px 0 6px!important;font-size:14px;line-height:1.4;max-height:26dvh;overflow:auto}[data-pt-study-controls]>button:not([data-pt-study-toggle]),[data-pt-study-actions] button{min-height:44px!important;font-size:15px!important}[data-pt-study-controls]>button:not([data-pt-study-toggle]){display:flex!important;width:100%;margin:8px 0 0!important}[data-pt-study-actions]{display:flex;gap:8px;margin-top:6px}[data-pt-study-actions] button{flex:1;margin:0!important}}';
      document.head.appendChild(layoutStyles);
      prototype.parentNode.insertBefore(layout, prototype);
      layout.appendChild(prototype);
      layout.appendChild(root);
    } else document.body.insertBefore(root, document.body.firstChild);

    function current() { return progress.tasks.find(function (task) { return task.id === progress.currentTaskId; }); }
    function definition() { return progress.protocol.tasks.find(function (task) { return task.id === progress.currentTaskId; }); }
    function text(parent, tag, value) {
      const node = document.createElement(tag);
      node.textContent = value;
      if (tag === 'small') node.style.cssText = 'display:block;color:#526173;font-size:12px;line-height:1.5;margin-bottom:8px;';
      if (tag === 'strong') node.style.cssText = 'display:block;font-size:16px;line-height:1.4;margin:8px 0;';
      if (tag === 'p') node.style.cssText = 'margin:12px 0;';
      parent.appendChild(node);
      return node;
    }
    function button(parent, label, callback, primary) {
      const node = text(parent, 'button', label);
      node.type = 'button';
      if (primary) node.setAttribute('data-pt-primary', '');
      node.disabled = busy;
      node.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:8px 12px;margin:8px 6px 0 0;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;color:#17212b;font:inherit;cursor:pointer;';
      if (primary) { node.style.background = '#1d4ed8'; node.style.borderColor = '#1d4ed8'; node.style.color = '#fff'; node.style.fontWeight = '600'; }
      node.addEventListener('click', function () { Promise.resolve().then(callback).catch(function () {}); });
      return node;
    }
    function showCompletion(taskId) {
      if (completionDialog) return;
      const dialog = document.createElement('dialog');
      completionDialog = dialog;
      dialog.className = 'pt-no-capture';
      dialog.setAttribute('data-pt-study-completion', '');
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      const taskIndex = progress.protocol.tasks.findIndex(function (task) { return task.id === taskId; });
      const title = 'Actividad ' + (taskIndex + 1) + ' de ' + progress.protocol.tasks.length + ' completada';
      dialog.setAttribute('aria-label', title);
      const styles = document.createElement('style');
      styles.textContent = '[data-pt-study-completion]::backdrop{background:transparent}[data-pt-study-completion] button:focus{outline:2px solid #1d4ed8;outline-offset:3px}';
      dialog.appendChild(styles);
      dialog.style.cssText = 'position:fixed;inset:0;margin:auto;box-sizing:border-box;width:calc(100% - 32px);max-width:400px;max-height:calc(100dvh - 32px);overflow:auto;padding:20px;border:1px solid #cbd5e1;border-radius:12px;background:#fff;color:#17212b;font:14px/1.5 system-ui;box-shadow:0 16px 64px #0005;';
      text(dialog, 'strong', title);
      const next = button(dialog, 'Continuar', function () {
        dialog.close();
        dialog.remove();
        completionDialog = null;
        awaitingContinue = false;
        render();
        if (!progress.currentTaskId) return command('finish');
        const start = root.querySelector('[data-pt-primary]');
        if (start) start.focus();
      }, true);
      next.disabled = false;
      next.style.minHeight = '44px';
      dialog.addEventListener('cancel', function (event) { event.preventDefault(); });
      dialog.addEventListener('keydown', function (event) {
        if (event.key === 'Tab') { event.preventDefault(); next.focus(); }
      });
      document.body.appendChild(dialog);
      dialog.showModal();
      next.focus();
    }
    function notifyStart(resumed) {
      const task = current();
      if (task && task.status === 'active' && config.onTaskStart) config.onTaskStart({ taskId: task.id, resumed: resumed, definition: definition() });
    }
    async function execute(operation) {
      if (busy) throw new Error('Espera a que se guarde la operación actual.');
      busy = true;
      message = '';
      pending = operation;
      render();
      try {
        const response = await config.send(operation.body, operation.moderator);
        if (destroyed) return progress;
        progress = response.study;
        const achieved = operation.body.action === 'observe' && progress.tasks.some(function (task) { return task.id === operation.body.taskId && task.status === 'completed'; });
        if (achieved) showCompletion(operation.body.taskId);
        if ((operation.body.action === 'end' || operation.body.action === 'observe') && progress.currentTaskId) awaitingContinue = true;
        pending = null;
        if (operation.body.action === 'start' || operation.body.action === 'resume') expanded = false;
        if (operation.body.action === 'end' || operation.body.action === 'observe' || operation.body.action === 'finish') expanded = true;
        if (operation.body.action === 'start' || operation.body.action === 'continue' || operation.body.action === 'resume') notifyStart(operation.body.action === 'resume');
        if (progress.status === 'completed' && !finished) {
          // A confirmed study close is distinct from the final replay upload.
          render();
          try { await config.finishRecording(); finished = true; }
          catch (error) { message = 'La participación terminó, pero falló el envío final de la grabación: ' + error.message; }
        }
        return progress;
      } catch (error) {
        message = error.message || 'No se pudo guardar. Reintenta antes de avanzar.';
        if (error.status === 409) {
          const response = await config.send({ action: 'read', commandId: crypto.randomUUID(), revision: progress.revision }, false);
          progress = response.study;
          pending = null;
          message = 'La sesión cambió. Revisa el estado y vuelve a realizar la acción.';
        }
        throw error;
      } finally { busy = false; render(); }
    }
    function command(action, fields, privileged) {
      if (progress.status === 'completed' && action !== 'read') return Promise.resolve(progress);
      return execute({ body: Object.assign({ action: action, ...(progress.currentTaskId ? { taskId: progress.currentTaskId } : {}), commandId: crypto.randomUUID(), revision: progress.revision, t: config.elapsed() }, fields), moderator: Boolean(privileged) });
    }
    function renderModerator() {
      if (moderator) moderator.remove();
      moderator = null;
      if (!moderatorOpen || !config.moderatorToken) return;
      moderator = document.createElement('section');
      moderator.className = 'pt-no-capture';
      moderator.setAttribute('data-pt-moderator', 'true');
      moderator.setAttribute('aria-label', 'Panel privado del especialista');
      moderator.style.cssText = 'margin-top:16px;padding-top:16px;border-top:1px solid #cbd5e1;';
      root.appendChild(moderator);
      text(moderator, 'h3', 'Evaluación privada').style.cssText = 'font:600 14px/1.5 system-ui;margin:0 0 12px;';
      const task = current();
      const def = definition();
      if (!task || !def) { text(moderator, 'p', 'Actividades terminadas. Las evaluaciones se pueden corregir en Tread.'); return; }
      text(moderator, 'p', def.criterion);
      const scoreLabel = text(moderator, 'label', 'Resultado');
      scoreLabel.style.cssText = 'display:block;margin:12px 0;';
      const score = document.createElement('select');
      score.setAttribute('aria-label', 'Resultado de la actividad');
      score.style.cssText = 'display:block;width:100%;min-height:40px;margin-top:6px;padding:8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#17212b;font:inherit;';
      [['', 'Sin evaluar'], ['2', 'Logrado (2)'], ['1', 'Parcial (1)'], ['0', 'No logrado (0)']].forEach(function (choice) {
        const option = text(score, 'option', choice[1]); option.value = choice[0];
      });
      scoreLabel.appendChild(score);
      const noteLabel = text(moderator, 'label', 'Notas privadas');
      noteLabel.style.cssText = 'display:block;margin:12px 0;';
      const note = document.createElement('textarea');
      note.setAttribute('aria-label', 'Notas privadas');
      note.rows = 3;
      note.style.cssText = 'display:block;box-sizing:border-box;width:100%;margin-top:6px;padding:8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#17212b;font:inherit;resize:vertical;';
      noteLabel.appendChild(note);
      const isLast = progress.protocol.tasks.at(-1).id === task.id;
      if (task.status === 'active') button(moderator, isLast ? 'Guardar y terminar estudio' : 'Guardar y terminar actividad', function () {
        return command('end', { result: 'done', score: score.value === '' ? null : Number(score.value), note: note.value || '' }, true).then(function () { moderatorOpen = false; render(); if (isLast) return command('finish', {}, true); });
      }, true);
      else text(moderator, 'p', 'Primero pulsa «Comenzar actividad» (arriba). Después podrás guardar la evaluación y terminar.');
    }
    function render() {
      if (destroyed) return;
      // Keep the reserved layout space while the modal replaces the instructions.
      root.style.visibility = completionDialog ? 'hidden' : '';
      root.replaceChildren();
      const visibleRecordingStatus = finished && (recordingStatus === 'ready' || recordingStatus === 'recording') ? 'stopped' : recordingStatus;
      // La barra solo se puede plegar mientras la actividad está en curso. Si hay algo que pulsar
      // (comenzar, continuar, reanudar, terminar o reintentar) se mantiene abierta.
      const currentTask = current();
      const mustStayOpen = !currentTask || currentTask.status !== 'active' || progress.status === 'completed' || Boolean(message) || Boolean(pending) || moderatorOpen;
      const isOpen = expanded || mustStayOpen;
      const blocked = !currentTask || currentTask.status !== 'active' || progress.status === 'completed' || Boolean(completionDialog) || moderatorOpen;
      scrim.hidden = !blocked;
      if (prototype) prototype.inert = blocked || prototypeWasInert;
      root.setAttribute('data-pt-collapsed', isOpen ? 'false' : 'true');
      const taskIndex = progress.protocol.tasks.findIndex(function (task) { return task.id === progress.currentTaskId; });
      const activityLabel = taskIndex >= 0 ? 'Actividad ' + (taskIndex + 1) + ' de ' + progress.protocol.tasks.length : '';
      const shortStatuses = { ready: 'Grabando', recording: 'Grabando', disabled: 'Sin grabación', declined: 'Sin grabación', withdrawn: 'Sin grabar · el estudio sigue', error: 'Error de grabación', stopped: 'Grabación detenida' };
      // Barra mínima para móvil: una línea con un toggle que despliega el resto hacia abajo.
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.setAttribute('data-pt-study-toggle', '');
      toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      toggle.setAttribute('aria-label', isOpen ? 'Ocultar panel del estudio' : 'Mostrar panel del estudio');
      const toggleLabel = document.createElement('span');
      toggleLabel.textContent = (activityLabel ? activityLabel + ' · ' : '') + (shortStatuses[visibleRecordingStatus] || 'Grabación no disponible');
      const toggleArrow = document.createElement('span');
      toggleArrow.setAttribute('aria-hidden', 'true');
      toggleArrow.textContent = mustStayOpen ? '' : (isOpen ? '▲' : '▼');
      toggle.appendChild(toggleLabel);
      toggle.appendChild(toggleArrow);
      toggle.addEventListener('click', function () { if (mustStayOpen) return; expanded = !expanded; render(); });
      const bar = document.createElement('div');
      bar.setAttribute('data-pt-study-bar', '');
      bar.appendChild(toggle);
      // Retirar el consentimiento de grabación: pequeño, dentro de la barra, nunca sobre el prototipo.
      const canWithdraw = !finished && typeof config.withdrawReplay === 'function' && typeof config.canWithdraw === 'function' && config.canWithdraw() &&
        (recordingStatus === 'ready' || recordingStatus === 'recording' || withdrawFailed);
      if (canWithdraw) {
        const withdraw = document.createElement('button');
        withdraw.type = 'button';
        withdraw.className = 'pt-no-capture';
        withdraw.setAttribute('data-pt-withdraw', '');
        withdraw.textContent = withdrawFailed ? 'Reintentar' : 'Dejar de grabar';
        withdraw.title = 'El estudio sigue, solo se deja de grabar tu pantalla.';
        withdraw.setAttribute('aria-label', withdrawFailed ? 'Reintentar retiro de grabación' : 'Dejar de grabar y continuar');
        withdraw.disabled = withdrawBusy;
        withdraw.addEventListener('click', function () {
          if (withdrawBusy) return;
          withdrawBusy = true;
          render();
          Promise.resolve().then(function () { return config.withdrawReplay(); })
            .then(function () { withdrawFailed = false; }, function () { withdrawFailed = true; })
            .then(function () { withdrawBusy = false; render(); });
        });
        bar.appendChild(withdraw);
      }
      root.appendChild(bar);
      if (activityLabel) text(root, 'small', activityLabel).setAttribute('data-pt-meta', '');
      const statuses = { ready: 'Grabación activa', recording: 'Grabación activa', disabled: 'Sin grabación habilitada', declined: 'Grabación no consentida', withdrawn: 'Grabación retirada · el estudio continúa', error: 'Error de grabación', stopped: 'Grabación detenida' };
      text(root, 'small', statuses[visibleRecordingStatus] || 'Grabación no disponible').setAttribute('data-pt-meta', '');
      if (progress.status === 'completed') {
        const status = text(root, 'p', finished
          ? (recordingStatus === 'error' ? 'Tus actividades están guardadas, pero no se pudo guardar toda la grabación. Ya puedes cerrar esta página.' : 'Gracias por participar. El estudio ha finalizado.')
          : 'Tus actividades están guardadas. Guardando la grabación… No cierres esta página. Puede tardar hasta 2 minutos.');
        status.setAttribute('role', 'status');
      }
      else {
        const task = current();
        const def = definition();
        if (task && def) {
          text(root, 'strong', def.title);
          if (task.status === 'pending' && awaitingContinue) {
            button(root, 'Continuar', function () { awaitingContinue = false; render(); }, true);
          } else if (task.status === 'pending') {
            text(root, 'p', def.instructions);
            text(root, 'small', 'Cuando estés listo, pulsa «Comenzar actividad».').setAttribute('data-pt-hint', '');
            button(root, 'Comenzar actividad', function () { return command('start'); }, true);
          } else if (task.status === 'active') {
            // La consigna va visible: ya vive dentro del toggle de la barra.
            text(root, 'p', def.instructions);
            // Las acciones quedan siempre visibles: no dependen de abrir la consigna.
            const actions = document.createElement('div');
            actions.setAttribute('data-pt-study-actions', '');
            root.appendChild(actions);
            if (def.completionActor === 'participant') {
              if (def.evaluation === 'manual') button(actions, 'Terminé', function () { return command('end', { result: 'done' }); }, true);
              button(actions, 'No lo logré', function () { return command('end', { result: 'not_achieved' }); });
              text(actions, 'small', def.evaluation === 'manual' ? 'Cuando creas haber terminado, pulsa «Terminé». Si no puedes, pulsa «No lo logré».' : 'Si no puedes continuar, pulsa «No lo logré».').setAttribute('data-pt-hint', '');
            } else text(actions, 'small', 'Actividad en curso. El especialista te avisará cuándo continuar.').setAttribute('data-pt-hint', '');
          } else button(root, 'Reanudar actividad', function () { return command('resume'); }, true);
        } else button(root, 'Terminar estudio', function () { return command('finish'); }, true);
        // After an attempt, disclose the next consigna only when the participant continues.
        const completed = progress.tasks.filter(function (entry) { return entry.status === 'completed'; });
        if (completed.length && task && task.status === 'pending') {
          // Pending activity already shows its own explicit Begin; it is not started by rendering.
          text(root, 'small', completed.length + ' actividades terminadas');
        }
      }
      if (config.moderatorToken && progress.status !== 'completed') button(root, moderatorOpen ? 'Ocultar especialista' : 'Especialista', toggleModerator);
      if (progress.status === 'completed' && !finished) button(root, 'Reintentar comprobación final', async function () { try { await config.finishRecording(); finished = true; message = ''; } catch (error) { message = error.message; } render(); });
      if (message) { const status = text(root, 'p', message); status.setAttribute('role', 'alert'); }
      if (pending && !busy) button(root, 'Reintentar guardado', retry);
      renderModerator();
      armExploreTimer();
    }
    async function toggleModerator() {
      expanded = true;
      if (!moderatorOpen) {
        try { progress = (await config.send({action:'read',commandId:crypto.randomUUID(),revision:progress.revision}, true)).study; }
        catch (error) { message=error.message; render(); return; }
      }
      moderatorOpen = !moderatorOpen; render();
    }
    function retry() { return pending ? execute(pending) : Promise.resolve(progress); }
    function goalValues(condition) {
      if (!condition) return [];
      const listed = Array.isArray(condition.values) ? condition.values.filter(Boolean) : [];
      const values = listed.length ? listed : (condition.value ? [condition.value] : []);
      return values.filter(function (value, index) { return values.indexOf(value) === index; });
    }
    function observe(condition) {
      const task = current(), def = definition();
      if (busy || !task || task.status !== 'active' || def.evaluation !== 'automatic' || !def.condition || def.condition.type !== condition.type || goalValues(def.condition).indexOf(condition.value) === -1) return Promise.resolve(progress);
      return command('observe', { condition: condition });
    }
    // ponytail: the limit is wall clock from the task start in this page. A reload before the server records the close can start it again.
    let exploreTimer = null;
    let exploreKey = '';
    function clearExploreTimer() {
      if (exploreTimer) clearTimeout(exploreTimer);
      exploreTimer = null;
    }
    function armExploreTimer() {
      const task = current(), def = definition();
      const seconds = def && !def.condition && task && task.status === 'active' && progress.status === 'active' ? def.exploreSeconds : 0;
      const started = task && task.startedAt ? Date.parse(task.startedAt) : NaN;
      // A failed close stays on the pending command and its retry button.
      if (pending || !seconds || !Number.isFinite(started)) { if (!pending) { clearExploreTimer(); exploreKey = ''; } return; }
      const key = task.id + '@' + task.startedAt;
      if (exploreTimer && exploreKey === key) return;
      clearExploreTimer();
      exploreKey = key;
      const wait = Math.min(seconds * 1000, Math.max(0, seconds * 1000 - (Date.now() - started)));
      exploreTimer = setTimeout(function () {
        exploreTimer = null;
        if (busy || destroyed || pending) return;
        exploreKey = '';
        command('end', { result: 'explored' }).catch(function () {});
      }, wait);
    }
    render();
    const heartbeat = setInterval(function () {
      if (!busy && progress.status !== 'completed') config.send({ action: 'heartbeat', commandId: crypto.randomUUID(), revision: progress.revision }, false).catch(function () {});
    }, 60000);
    return {
      startTask: function (id) { return command('start', id ? { taskId: id } : undefined); },
      endTask: function (result) { return command('end', { result: result || 'done' }); },
      continueTask: function () { awaitingContinue = false; render(); return Promise.resolve(progress); },
      finishStudy: function () { return command('finish'); },
      resume: function () { return command('resume'); },
      observe: observe,
      retry: retry,
      suspend: function () { return command('suspend'); },
      getProgress: function () { return progress; },
      setRecordingStatus: function (status) { recordingStatus = status; render(); },
      toggleModerator: toggleModerator,
      destroy: function () {
        destroyed = true;
        scrim.remove();
        if (prototype) prototype.inert = prototypeWasInert;
        clearInterval(heartbeat); clearExploreTimer(); if (completionDialog) { completionDialog.close(); completionDialog.remove(); } root.remove(); if (moderator) moderator.remove();
        if (layout && layout.parentNode) { layout.parentNode.insertBefore(prototype, layout); layout.remove(); }
        if (layoutStyles) layoutStyles.remove();
      }
    };
  }
  window.PrototypeStudy = { create: create };
})();
