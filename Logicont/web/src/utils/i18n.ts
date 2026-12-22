export type AppLanguage = 'ja' | 'en';

export function resolveLang(lang?: AppLanguage): AppLanguage {
  return lang === 'en' ? 'en' : 'ja';
}

export function tr(lang: AppLanguage, ja: string, en: string): string {
  return lang === 'en' ? en : ja;
}
