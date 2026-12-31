'use client';

import { createContext, useCallback, useContext } from 'react';
import { translate, type Vars } from '@/lib/research/i18n';
import type { Language } from '@/lib/research/settings';

export const LanguageContext = createContext<Language>('es');

/** Participant texts in the language of the study. */
export function useT() {
  const language = useContext(LanguageContext);
  return useCallback((text: string, vars?: Vars) => translate(language, text, vars), [language]);
}
