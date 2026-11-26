import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { TRANSLATIONS, type LangCode, type TranslationKey } from '../i18n';

interface I18nContextValue {
  lang: LangCode;
  setLang: (next: LangCode) => void;
  t: (key: TranslationKey) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<LangCode>(() => {
    const saved = localStorage.getItem('urlscanner_lang');
    if (saved === 'en' || saved === 'id' || saved === 'es' || saved === 'ja') {
      return saved;
    }
    return 'en';
  });

  useEffect(() => {
    localStorage.setItem('urlscanner_lang', lang);
    document.documentElement.lang = lang;
  }, [lang]);

  const t = (key: TranslationKey): string => TRANSLATIONS[lang][key] ?? TRANSLATIONS.en[key];

  return (
    <I18nContext.Provider value={{ lang, setLang, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used inside I18nProvider');
  }
  return ctx;
}
