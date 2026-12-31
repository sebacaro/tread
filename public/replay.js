(function () {
  'use strict';

  const source = document.currentScript;
  const vendorUrl = new URL('vendor/rrweb-record.min.js', source.src).href;
  // Origin keepalive is 64 KiB. Ingest reserves 10 KiB on pagehide; replay keeps the rest.
  const ORIGIN_KEEPALIVE = 64000;
  const REPLAY_KEEPALIVE = 52000;
  let vendorReady;

  function keepaliveState() {
    if (!window.TreadKeepalive) {
      window.TreadKeepalive = { origin: ORIGIN_KEEPALIVE, ingestCap: 10000, replayCap: REPLAY_KEEPALIVE, used: 0 };
    }
    return window.TreadKeepalive;
  }

  function loadRecorder() {
    if (window.rrwebRecord) return Promise.resolve();
    if (!vendorReady) vendorReady = new Promise(function (resolve, reject) {
      const script = document.createElement('script');
      script.src = vendorUrl;
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
    return vendorReady;
  }

  async function start(config) {
    if (typeof CompressionStream !== 'function') return null;
    await loadRecorder();
    if (config.signal && config.signal.aborted) return null;
    const record = window.rrwebRecord.record || window.rrwebRecord;
    if (config.masking.maskTextSelector) document.querySelector(config.masking.maskTextSelector);
    if (config.masking.blockSelector) document.querySelector(config.masking.blockSelector);
    const seqKey = 'pt-replay-seq:' + config.sessionId;
    let seq = 0;
    try {
      const saved = Number(sessionStorage.getItem(seqKey));
      if (Number.isSafeInteger(saved) && saved >= 0 && saved < 2147483647) seq = saved;
    } catch { /* Storage is optional. */ }
    let buffer = [];
    let bufferBytes = 2;
    let discarded = false;
    let stopped = false;
    let stopRecord;
    let interval;
    let pending = Promise.resolve();
    let pendingBytes = 0;
    let lastFlushAt = Date.now();
    let activeRequest;
    let lastUploadedSeq = null;
    let prepared = null;
    let encoding = null;
    let inflight = null;
    let taken = null;
    let encodeGeneration = 0;
    let keepaliveBytes = 0;
    let closeReserve = 0;
    let preparing = false;
    let prepareAgain = false;
    keepaliveState();
    let resolveSnapshot;
    const snapshotReady = new Promise(function (resolve) { resolveSnapshot = resolve; });
    const abort = function () { stop({ discard: true }); };
    const visibilityChanged = function () { if (document.visibilityState === 'hidden') flush(true); };

    function crc32(bytes) {
      let crc = ~0;
      for (let i = 0; i < bytes.length; i++) {
        crc ^= bytes[i];
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
      }
      return ~crc >>> 0;
    }

    // Uncompressed gzip so pagehide can POST without waiting for CompressionStream.
    function gzipStore(bytes) {
      const blocks = [];
      let offset = 0;
      do {
        const length = Math.min(65535, bytes.length - offset);
        const block = new Uint8Array(5 + length);
        block[0] = offset + length >= bytes.length ? 1 : 0;
        block[1] = length & 255;
        block[2] = length >>> 8;
        block[3] = ~length & 255;
        block[4] = (~length >>> 8) & 255;
        block.set(bytes.subarray(offset, offset + length), 5);
        blocks.push(block);
        offset += length;
      } while (offset < bytes.length);
      const crc = crc32(bytes);
      const size = bytes.length >>> 0;
      const output = new Uint8Array(10 + blocks.reduce(function (sum, block) { return sum + block.length; }, 0) + 8);
      output.set([0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0, 0, 255]);
      let position = 10;
      for (const block of blocks) { output.set(block, position); position += block.length; }
      output[position++] = crc & 255;
      output[position++] = (crc >>> 8) & 255;
      output[position++] = (crc >>> 16) & 255;
      output[position++] = (crc >>> 24) & 255;
      output[position++] = size & 255;
      output[position++] = (size >>> 8) & 255;
      output[position++] = (size >>> 16) & 255;
      output[position] = (size >>> 24) & 255;
      return new Blob([output]);
    }

    function rememberPrepared() {
      // Raw size can exceed the keepalive budget while the gzip still fits, so always prepare.
      if (discarded) { prepared = null; preparing = false; prepareAgain = false; return; }
      if (!buffer.length) { prepared = null; return; }
      if (preparing) { prepareAgain = true; return; }
      preparing = true;
      const json = JSON.stringify(buffer);
      const count = buffer.length;
      new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).blob().then(function (blob) {
        preparing = false;
        const current = buffer.length ? JSON.stringify(buffer) : '';
        // Keep the longest matching gzip: a late shorter job must not replace a newer prefix.
        if (!discarded && (current === json || JSON.stringify(buffer.slice(0, count)) === json)
          && (!prepared || count >= prepared.count)) {
          prepared = { json: json, blob: blob, count: count };
        }
        if (prepareAgain) { prepareAgain = false; rememberPrepared(); }
      }).catch(function () {
        preparing = false;
        if (prepareAgain) { prepareAgain = false; rememberPrepared(); }
      });
    }

    function replayBudget() {
      const shared = keepaliveState();
      // shared.used already includes this recorder's in-flight bytes; subtract only ingest.
      const ingestUsed = Math.max(0, shared.used - keepaliveBytes);
      return Math.min(shared.replayCap, Math.max(0, shared.origin - ingestUsed));
    }

    function encodeClose(events) {
      const json = JSON.stringify(events);
      if (prepared && prepared.json === json && fitsKeepalive(prepared.blob.size)) return prepared.blob;
      if (prepared && prepared.count > 0 && prepared.count < events.length
        && JSON.stringify(events.slice(0, prepared.count)) === prepared.json
        && fitsKeepalive(prepared.blob.size)) {
        return { prefix: prepared.blob, rest: events.slice(prepared.count) };
      }
      return gzipStore(new TextEncoder().encode(json));
    }

    function fitsKeepalive(size) {
      const budget = replayBudget();
      return size < budget && keepaliveBytes + size + closeReserve <= budget;
    }

    function fail(reason, details) {
      if (discarded) return;
      console.warn('[Tread replay] recording_stopped', { reason: reason, status: details && details.status });
      if (config.onStatusChange) config.onStatusChange('error', { reason: reason, status: details && details.status, seq: details && details.seq });
      stop({ discard: true });
    }

    function appendTaskEnd() {
      try {
        record.addCustomEvent('task-end', {});
      } catch {
        if (discarded || stopped) return;
        const event = { type: 5, timestamp: Date.now(), data: { tag: 'task-end', payload: {} } };
        buffer.push(event);
        bufferBytes += new TextEncoder().encode(JSON.stringify(event)).length + 1;
      }
    }

    function haltRecording() {
      const halt = stopRecord;
      stopRecord = null;
      if (!halt) return;
      try { halt(); } catch { /* Teardown must not cancel the close upload. */ }
    }

    function stop(options) {
      if (!stopped) {
        if (stopRecord && !(options && options.discard)) appendTaskEnd();
        stopped = true;
        clearInterval(interval);
        document.removeEventListener('visibilitychange', visibilityChanged);
      }
      if (config.signal) config.signal.removeEventListener('abort', abort);
      if (options && options.discard) {
        resolveSnapshot(false);
        discarded = true;
        buffer = [];
        bufferBytes = 2;
        prepared = null;
        encoding = null;
        inflight = null;
        taken = null;
        encodeGeneration++;
        if (activeRequest) activeRequest.abort();
        haltRecording();
        return pending;
      }
      if (discarded) {
        haltRecording();
        return pending;
      }
      // Start the keepalive upload before rrweb teardown so pagehide cannot lose the close.
      let uploading = pending;
      try {
        uploading = flush(options && options.keepalive);
      } finally {
        haltRecording();
      }
      let deadline;
      const expired = new Promise(function (resolve) {
        deadline = setTimeout(function () {
          fail('upload_timeout');
          resolve();
        }, 120000);
      });
      return Promise.race([uploading, expired]).finally(function () { clearTimeout(deadline); });
    }

    // shortcut: retries live in this tab for at most fifteen requests; closing it can lose pending chunks.
    async function send(body, chunkSeq, keepalive, attempt) {
      if (discarded) return false;
      if (keepalive && !fitsKeepalive(body.size) && attempt === 0) {
        console.warn('[Tread replay] keepalive_discard', {
          bytes: body.size, inFlight: keepaliveBytes
        });
        return false;
      }
      const controller = new AbortController();
      activeRequest = controller;
      const timeout = setTimeout(function () { controller.abort(); }, 15000);
      let status = 0;
      let retryAfter = 0;
      let reason = 'network_error';
      const useKeepalive = Boolean(keepalive && fitsKeepalive(body.size));
      if (useKeepalive) {
        keepaliveBytes += body.size;
        keepaliveState().used += body.size;
      }
      try {
        if (inflight && inflight.seq === chunkSeq) inflight.started = true;
        const response = await fetch(config.apiBase + '/api/replay?sessionId=' + encodeURIComponent(config.sessionId) + '&seq=' + chunkSeq, {
          method: 'POST', body: body, credentials: 'same-origin', signal: controller.signal,
          // Close never falls back to keepalive:false; oversized unload bodies are dropped above.
          keepalive: useKeepalive,
          headers: { 'Content-Type': 'application/octet-stream', 'x-project-token': config.token, 'x-session-credential': config.sessionCredential || '' }
        });
        status = response.status;
        if (response.ok) return true;
        reason = 'http_error';
        retryAfter = Number(response.headers.get('Retry-After')) || 0;
      } catch {
        if (controller.signal.aborted) reason = 'request_timeout';
      } finally {
        if (useKeepalive) {
          keepaliveBytes -= body.size;
          keepaliveState().used = Math.max(0, keepaliveState().used - body.size);
        }
        clearTimeout(timeout);
        activeRequest = null;
      }
      if (discarded) return false;
      if ((!status || status === 408 || status === 429 || (status >= 500 && status !== 507)) && attempt < 14) {
        console.warn('[Tread replay] upload_retry', {
          status: status, reason: reason, attempt: attempt + 1
        });
        await new Promise(function (resolve) { setTimeout(resolve, Math.min(10000, Math.max(retryAfter * 1000, 2 ** attempt * 1000))); });
        return send(body, chunkSeq, keepalive, attempt + 1);
      }
      // Missing incremental events make the following chunks unreliable too.
      fail(reason, { seq: chunkSeq, status: status });
      return false;
    }

    async function sendEvents(events, keepalive) {
      if (discarded || !events.length) return;
      const generation = encodeGeneration;
      encoding = events;
      const raw = new Blob([JSON.stringify(events)]);
      const compressed = await new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).blob();
      if (discarded || generation !== encodeGeneration) return;
      encoding = null;
      const limit = keepalive ? Math.min(config.maxChunkBytes, 30000) : config.maxChunkBytes;
      if ((raw.size > limit || compressed.size > limit) && events.length > 1) {
        const middle = Math.ceil(events.length / 2);
        await sendEvents(events.slice(0, middle), keepalive);
        await sendEvents(events.slice(middle), keepalive);
        return;
      }
      if (raw.size > 8 * 1048576 || compressed.size > Math.min(config.maxChunkBytes, 4500000)) {
        fail('event_too_large', { seq: seq });
        return;
      }
      const chunkSeq = seq++;
      try { sessionStorage.setItem(seqKey, String(seq)); } catch { /* Storage is optional. */ }
      inflight = { body: compressed, seq: chunkSeq, events: events, started: false, keepalive: Boolean(keepalive) };
      if (taken && taken.events === events) taken.seq = chunkSeq;
      if (await send(compressed, chunkSeq, keepalive, 0)) lastUploadedSeq = chunkSeq;
      if (inflight && inflight.seq === chunkSeq) inflight = null;
    }

    function postKeepalive(body, chunkSeq, events) {
      inflight = { body: body, seq: chunkSeq, events: events, started: false, keepalive: true };
      const uploading = send(body, chunkSeq, true, 0);
      pending = pending.then(function () { return uploading; }).then(function (ok) {
        if (ok) lastUploadedSeq = chunkSeq;
        if (inflight && inflight.seq === chunkSeq) inflight = null;
      }).catch(function () { fail('encoding_error'); });
    }

    function isTaskEnd(event) {
      return Boolean(event && event.type === 5 && event.data && event.data.tag === 'task-end');
    }

    function fitClosePayload(events) {
      let body = encodeClose(events);
      if (body && body.prefix) {
        if (fitsKeepalive(body.prefix.size)) return { events: events.slice(0, prepared.count), body: body.prefix, dropped: 0, rest: body.rest };
      } else if (body && fitsKeepalive(body.size)) return { events: events, body: body, dropped: 0 };
      for (let start = 1; start < events.length; start++) {
        const suffix = events.slice(start);
        body = encodeClose(suffix);
        if (body && body.prefix) continue;
        if (body && fitsKeepalive(body.size)) return { events: suffix, body: body, dropped: start };
      }
      return { events: [], body: null, dropped: events.length };
    }

    function postCloseChunk(events) {
      if (!events.length) return;
      const fitted = fitClosePayload(events);
      if (fitted.dropped) {
        const lostSnapshot = events.slice(0, fitted.dropped).some(function (event) { return event.type === 2; })
          || (!fitted.events.length && events.some(function (event) { return event.type === 2; }));
        console.warn('[Tread replay] keepalive_discard', {
          dropped: fitted.dropped, kept: fitted.events.length
        });
        // A type-2 snapshot is one event: if its stored gzip exceeds the remaining budget, it cannot travel on pagehide.
        if (lostSnapshot) {
          console.warn('[Tread replay] snapshot_lost', {
            reason: 'snapshot_exceeds_keepalive',
            bytes: gzipStore(new TextEncoder().encode(JSON.stringify(events.filter(function (event) { return event.type === 2; })))).size
          });
        }
      }
      if (fitted.events.length) {
        const chunkSeq = seq++;
        try { sessionStorage.setItem(seqKey, String(seq)); } catch { /* Storage is optional. */ }
        postKeepalive(fitted.body, chunkSeq, fitted.events);
      }
      if (fitted.rest && fitted.rest.length) postCloseChunk(fitted.rest);
    }

    function sendClose(events) {
      if (discarded || !events.length) return;
      // Keep the prepared gzip of the pending delta; task-end travels as its own tiny chunk.
      if (isTaskEnd(events[events.length - 1]) && events.length > 1) {
        const taskEnd = events[events.length - 1];
        closeReserve = gzipStore(new TextEncoder().encode(JSON.stringify([taskEnd]))).size;
        postCloseChunk(events.slice(0, -1));
        closeReserve = 0;
        postCloseChunk([taskEnd]);
        return;
      }
      postCloseChunk(events);
    }

    function flush(keepalive) {
      if (discarded) return pending;
      if (keepalive) {
        encodeGeneration++;
        const rescued = [];
        if (inflight && inflight.body && lastUploadedSeq !== inflight.seq && (!inflight.started || !inflight.keepalive)) {
          if (fitsKeepalive(inflight.body.size)) postKeepalive(inflight.body, inflight.seq, inflight.events);
          else console.warn('[Tread replay] keepalive_discard', {
            bytes: inflight.body.size, inFlight: keepaliveBytes
          });
        } else {
          // A hung snapshot encode must not hide a later batch waiting in taken.
          if (encoding && encoding.length) rescued.push.apply(rescued, encoding);
          if (taken && taken.events && taken.seq == null && taken.events !== encoding) rescued.push.apply(rescued, taken.events);
        }
        encoding = null;
        taken = null;
        if (buffer.length) rescued.push.apply(rescued, buffer);
        buffer = [];
        bufferBytes = 2;
        lastFlushAt = Date.now();
        if (rescued.length) {
          pendingBytes += 2;
          try { sendClose(rescued); } catch { fail('encoding_error'); }
          pending = pending.finally(function () { pendingBytes -= 2; });
        }
        prepared = null;
        return pending;
      }
      if (!buffer.length) return pending;
      const events = buffer;
      const size = bufferBytes;
      buffer = [];
      bufferBytes = 2;
      prepared = null;
      lastFlushAt = Date.now();
      pendingBytes += size;
      if (pendingBytes > 8 * 1048576) {
        fail('queue_overflow', { pendingBytes: pendingBytes });
        return pending;
      }
      taken = { events: events, seq: null };
      pending = pending.then(function () { return sendEvents(events, false); }).catch(function () {
        fail('encoding_error');
      }).finally(function () {
        pendingBytes -= size;
        if (taken && taken.events === events) taken = null;
      });
      return pending;
    }

    if (config.signal) config.signal.addEventListener('abort', abort, { once: true });
    stopRecord = record({
      recordAfter: 'DOMContentLoaded',
      maskTextSelector: config.masking.maskTextSelector || undefined,
      blockSelector: config.masking.blockSelector || undefined,
      maskAllInputs: true,
      maskInputOptions: { password: true },
      blockClass: 'pt-no-capture',
      emit: function (event) {
        if (discarded || stopped) return;
        buffer.push(event);
        if (event.type === 2) resolveSnapshot(true);
        bufferBytes += new TextEncoder().encode(JSON.stringify(event)).length + 1;
        rememberPrepared();
        if (event.type === 2 || bufferBytes >= config.maxChunkBytes || Date.now() - lastFlushAt >= config.flushIntervalMs) flush(false);
      }
    });
    if (!stopRecord) { stop({ discard: true }); return null; }
    if (stopped) haltRecording();
    else {
      interval = setInterval(function () { flush(false); }, config.flushIntervalMs);
      document.addEventListener('visibilitychange', visibilityChanged);
    }
    if (!await snapshotReady || discarded) return null;
    function markTaskStart(timestamp) {
      record.addCustomEvent('task-start', { taskStartedAtLocal: timestamp });
    }
    if (config.taskStartedAtLocal != null) markTaskStart(config.taskStartedAtLocal);
    if (config.onStatusChange) config.onStatusChange('recording');
    return { flush: flush, stop: stop, markTaskStart: markTaskStart };
  }

  window.PrototypeReplay = { start: start };
})();
