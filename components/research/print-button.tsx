'use client';

// Saving as PDF is the browser's print dialog: everything collapsed or not loaded yet has to be there.
import { useEffect } from 'react';
import { PRIMARY } from './ui';

const openAll = () => {
  for (const element of document.querySelectorAll('details')) element.open = true;
  for (const image of document.images) image.loading = 'eager';
};

export function PrintButton() {
  // Also when printing from the browser menu.
  useEffect(() => {
    window.addEventListener('beforeprint', openAll);
    return () => window.removeEventListener('beforeprint', openAll);
  }, []);
  async function print() {
    openAll();
    // An image that fails to load must not block the dialog.
    await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
    window.print();
  }
  return <button type="button" onClick={print} className={`${PRIMARY} print:hidden`}>Guardar como PDF</button>;
}
