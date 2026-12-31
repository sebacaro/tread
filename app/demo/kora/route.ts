import { connection } from 'next/server';
import { demoGuestEnabled, DEMO_PROJECT_ID, DEMO_PROJECT_SLUG } from '@/lib/demo';
import { fromGuest } from '@/lib/guest-request';
import { getProjectBySlug } from '@/lib/projects';

export const instant = false;

function escapeAttribute(value: string) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * Public demo prototype, served only while both demo flags are on. The tracker token is the same
 * public snippet a participant page embeds. The demo guest gets the page without the tracker: it
 * looks at the prototype and leaves no session or click (the write routes refuse it as well).
 */
export async function GET(request: Request) {
  await connection();
  if (!demoGuestEnabled()) return new Response('Not found.', { status: 404 });
  const project = await getProjectBySlug(DEMO_PROJECT_SLUG);
  if (!project || project.id !== DEMO_PROJECT_ID || project.status !== 'active') {
    return new Response('Demo prototype is not loaded.', { status: 404 });
  }
  const guest = await fromGuest(request.headers.get('cookie'));
  const tracker = guest
    ? `<p role="status" style="max-width:390px;margin:0 auto;padding:8px 24px;font-size:13px">Vista de invitado: esta demo no registra sesiones ni clics.</p>`
    : `<script src="/tracker.js?v=8"
  data-project-id="${escapeAttribute(project.id)}"
  data-token="${escapeAttribute(project.ingestToken)}"
  data-study-type="task"></script>`;
  const html = `<!doctype html>
<html lang="es">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kora Cafe</title>
<style>
  body { margin: 0; font: 16px/1.4 sans-serif; background: #f6f1ea; color: #1f1a17; }
  main { max-width: 390px; min-height: 100dvh; margin: 0 auto; padding: 24px; background: #fff; }
  button { display: block; width: 100%; margin: 12px 0; padding: 14px; border: 0; border-radius: 12px; background: #1f1a17; color: #fff; }
  section[hidden] { display: none; }
</style>
<main id="phone" data-screen="home">
  <section data-screen="home">
    <h1>Kora Cafe</h1>
    <p>Pedido para llevar.</p>
    <button type="button" data-go="menu">Ver menú</button>
  </section>
  <section data-screen="menu" hidden>
    <h1>Menú</h1>
    <button type="button" data-go="pago">Pagar</button>
  </section>
  <section data-screen="pago" hidden>
    <h1>Pago</h1>
    <p>Total de demostración.</p>
  </section>
</main>
<script>
  document.querySelectorAll('[data-go]').forEach((button) => {
    button.addEventListener('click', () => {
      const next = button.getAttribute('data-go');
      document.querySelectorAll('main section').forEach((section) => { section.hidden = section.dataset.screen !== next; });
      document.getElementById('phone').dataset.screen = next;
    });
  });
</script>
${tracker}
</html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
