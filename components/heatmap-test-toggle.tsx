'use client';

import { useRouter } from 'next/navigation';

export function HeatmapTestToggle({ enabled, descriptionId = 'heatmap-tests-description' }: { enabled: boolean; descriptionId?: string }) {
  const router = useRouter();
  return <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm sm:px-5">
    <label className="flex cursor-pointer items-center gap-2">
      <input type="checkbox" role="switch" checked={enabled} onChange={(event) => {
        const url = new URL(window.location.href);
        if (event.target.checked) url.searchParams.set('pruebas', '1');
        else url.searchParams.delete('pruebas');
        router.replace(`${url.pathname}${url.search}${url.hash}`, { scroll: false });
      }} aria-describedby={descriptionId} />
      Incluir sesiones de prueba
    </label>
    <span id={descriptionId} className="text-slate-600">{enabled ? 'Incluye pruebas en los resultados y el mapa de calor' : 'Excluye pruebas de los resultados y el mapa de calor'}</span>
  </div>;
}
