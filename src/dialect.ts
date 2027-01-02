import type { Dialect } from '@mcs-runtime/core';

/** The language ids `contributes.languages` declares. */
export const LANGUAGE_IDS = ['a51', 'a251'];

export function dialectOfLanguage(languageId: string): Dialect {
  return languageId === 'a251' ? 'a251' : 'a51';
}

/** Same extension mapping as `contributes.languages`. */
export function dialectOfPath(filePath: string): Dialect {
  return filePath.toLowerCase().endsWith('.a251') ? 'a251' : 'a51';
}
