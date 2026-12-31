import { PAGE } from '@/components/research/ui';

export default function Loading() {
  return (
    <div role="status" aria-label="Cargando Investigación" className={`${PAGE} animate-pulse space-y-6 py-8 motion-reduce:animate-none`}>
      <div className="h-8 w-56 rounded bg-slate-200" />
      <div className="h-4 w-80 max-w-full rounded bg-slate-200" />
      {[0, 1, 2].map((row) => <div key={row} className="h-20 rounded-xl border border-slate-200 bg-white" />)}
    </div>
  );
}
