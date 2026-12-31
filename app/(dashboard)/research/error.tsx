'use client';

import { EmptyState, PAGE, PRIMARY } from '@/components/research/ui';

export default function ResearchError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <div role="alert" className={`${PAGE} py-8`}>
      <EmptyState title="No pudimos cargar esta página">
        <p>Revisa tu conexión y vuelve a intentarlo.</p>
        <button type="button" onClick={() => retry()} className={PRIMARY}>Reintentar</button>
      </EmptyState>
    </div>
  );
}
