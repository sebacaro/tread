import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReplayPlayer } from '../../components/replay-player';

async function initialize() {
  const query = new URLSearchParams(location.search);
  const width = Number(query.get('width')) || 3840;
  const height = Number(query.get('height')) || 2160;
  const duration = Number(query.get('duration')) || 5000;
  const timestamp = 1700000000000;
  let id = 1;
  const text = (textContent) => ({ type: 3, id: id++, textContent });
  const element = (tagName, attributes, childNodes) => ({ type: 2, id: id++, tagName, attributes, childNodes });
  const documentNode = {
    type: 0, id: id++, childNodes: [element('html', {}, [
      element('head', {}, [element('style', {}, [text('body{margin:0;background:#dbeafe;font:32px sans-serif}h1{margin:40px}')])]),
      element('body', {}, [element('h1', {}, [text(`${width} × ${height} — grabación local`)])]),
    ])],
  };
  const events = [
    { type: 4, timestamp, data: { href: 'https://offline.example/', width, height } },
    { type: 2, timestamp: timestamp + 1, data: { node: documentNode, initialOffset: { top: 0, left: 0 } } },
    { type: 5, timestamp: timestamp + 2, data: { tag: 'task-start', payload: { taskStartedAtLocal: timestamp } } },
    { type: 3, timestamp: timestamp + 1000, data: { source: 4, width: width * 2, height: height * 2 } },
    { type: 5, timestamp: timestamp + duration, data: { tag: 'task-end', payload: {} } },
  ];
  const gzip = await new Response(new Blob([JSON.stringify(events)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  window.fetch = async (url) => {
    if (!String(url).endsWith('/replay/chunks/0')) throw new Error('Only local replay chunks are available');
    return new Response(gzip.slice(0));
  };
  const manifest = {
    sessionId: 'local-session', taskStartedAt: new Date(timestamp).toISOString(),
    chunks: [{ seq: 0, firstTs: new Date(timestamp).toISOString(), lastTs: new Date(timestamp + duration).toISOString(), storedBytes: gzip.byteLength, hasFullSnapshot: true }],
    markers: [
      { t: 0, type: 'start', hitType: null, screen: 'inicio' },
      { t: 1000, type: 'click', hitType: 'hit', screen: 'pantalla ancha' },
      { t: duration, type: 'finish', hitType: null, screen: 'fin' },
    ],
  };

  createRoot(document.getElementById('app')).render(
    <div className={DASHBOARD_FRAME_CLASS}>
      <aside className={DASHBOARD_ASIDE_CLASS}><p className="p-5">Tread</p></aside>
      <main className={DASHBOARD_MAIN_CLASS}>
        <div className={REPLAY_PAGE_CLASS}>
          <h1 className="text-xl font-semibold">Grabación local</h1>
          <section className={REPLAY_SECTION_CLASS}>
            <ReplayPlayer projectId="local-project" manifest={manifest} editor />
          </section>
        </div>
      </main>
    </div>,
  );

  window.inspectReplayLayout = () => {
    const viewport = document.querySelector('[aria-label="Reproducción de la sesión"]');
    const main = document.querySelector('main');
    const root = viewport.firstElementChild;
    const wrapper = root.querySelector('.replayer-wrapper');
    const style = getComputedStyle(viewport);
    return {
      windowWidth: innerWidth, documentWidth: document.documentElement.scrollWidth,
      mainWidth: main.clientWidth, mainRight: main.getBoundingClientRect().right,
      mainMinWidth: getComputedStyle(main).minWidth,
      contentWidth: viewport.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      rootWidth: root.getBoundingClientRect().width,
      wrapperWidth: wrapper.getBoundingClientRect().width,
      iframeWidth: Number(wrapper.querySelector('iframe').width),
      rangeWidth: document.querySelector('input[type="range"]').getBoundingClientRect().width,
    };
  };
  window.assertReplayLayout = () => {
    const sizes = window.inspectReplayLayout();
    if (sizes.documentWidth > sizes.windowWidth + 1 || sizes.mainRight > sizes.windowWidth + 1 ||
        sizes.rootWidth > sizes.contentWidth + 1 || sizes.rangeWidth > sizes.mainWidth) {
      throw new Error(`Replay overflow: ${JSON.stringify(sizes)}`);
    }
    return sizes;
  };

}
void initialize();
