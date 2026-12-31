import { StudyTaskEditor } from '../../components/study-task-editor';

// Local-only transport: this fixture never contacts the application or a database.
window.studyMock = { screens: ['inicio', 'detalle-pago'], status: 200, calls: [], copied: '', version: 2, copyPending: false, clipboardCalls: [], clipboardDenied: false };
window.fetch = async (url, options = {}) => {
  const state = window.studyMock;
  state.calls.push({ url, ...options });
  if ((!options.method && !url.endsWith('/screens')) || url.includes('participant-links')) {
    state.copyPending = true;
    await new Promise(resolve => setTimeout(resolve, 30));
    state.copyPending = false;
  }
  if (state.status !== 200) return Response.json({}, { status: state.status });
  if (url.endsWith('/screens')) return Response.json({ screens: state.screens, hotspots: state.hotspots });
  if (options.method === 'PUT') return Response.json({ protocol: { version: ++state.version, tasks: JSON.parse(options.body).tasks } });
  if (options.method === 'PATCH') return Response.json({ project: { prototypeUrl: JSON.parse(options.body).prototypeUrl } });
  if (url.includes('participant-links')) {
    const revoked = JSON.parse(options.body ?? '{}').action === 'revoke';
    return Response.json({ url: revoked ? null : 'https://local.example/share/demo?pt=fake-only&ref=participante&invite=fake-invitation',
      campaign: revoked ? null : { expiresAt: '2027-01-19T12:00:00Z', admittedCount: 2, maxAdmissions: 30, bytesUsed: 100, bytesBudget: 20971520, reservedBytes: 200 }, reasons: [] });
  }
  return Response.json({ snippet: '<script src="https://local.example/tracker.js" data-project-id="demo" data-token="fake-only" data-study-protocol="1"></script>' });
};
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
  write: async items => {
    const state = window.studyMock;
    state.clipboardCalls.push({ pending: state.copyPending });
    if (state.clipboardDenied) throw new DOMException('Denied', 'NotAllowedError');
    state.copied = await (await items[0].getType('text/plain')).text();
  },
  writeText: async text => {
    if (window.studyMock.clipboardDenied) throw new DOMException('Denied', 'NotAllowedError');
    window.studyMock.copied = text;
  },
} });
export function StudySimpleFixture({ emptyGoal = false, savedGoal = false, noTasks = false, manualGoal = false, invalidGoal } = {}) {
  return <main className="mx-auto max-w-5xl p-4 text-slate-900"><h1 className="mb-4 text-2xl font-semibold">Estudio de pagos · datos simulados</h1><StudyTaskEditor projectId="demo" searchParams={{}} prototypeUrl="https://prototype.example" protocol={{ version: 2, tasks: noTasks ? [] : manualGoal ? [{ id: 'manual-goal', title: 'Revisar el pago', instructions: 'Mira el pago y espera al especialista.', criterion: 'El especialista decide', evaluation: 'manual', completionActor: 'moderator', condition: { type: 'screen', value: 'obsolete', values: ['detalle-pago', 'inicio'] } }] : invalidGoal ? [{ id: "invalid", title: "Tarea", instructions: "Instrucciones", evaluation: "automatic", completionActor: "participant", condition: invalidGoal === 'absent' ? undefined : invalidGoal === 'missing-value' ? { type: "screen" } : { type: "screen", value: invalidGoal === 'blank' ? "   " : "" } }] : emptyGoal || savedGoal ? [{ id: "edge", title: "Tarea", instructions: "Instrucciones", evaluation: "automatic", completionActor: "participant", condition: { type: "screen", value: savedGoal ? "meta-guardada" : "" } }] : [
    { id: 'legacy-task', title: 'Encontrar un pago', instructions: 'Encuentra el último pago realizado.', criterion: 'Criterio privado de prueba', evaluation: 'manual', completionActor: 'moderator' },
    { id: 'legacy-auto', title: 'Abrir el detalle', instructions: 'Revisa los datos del pago.', criterion: '', evaluation: 'automatic', completionActor: 'participant', condition: { type: 'hotspot', value: 'abrir-detalle' } },
  ] }} /></main>;
}
