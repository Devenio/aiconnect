// The copy the interface modules and their conversation parts read: the page's language and the words of
// that language. AiConnectProvider supplies it beside its client. PartsProvider supplies it alone, for a
// host that draws the parts in its own pages and has no client.

import { createContext, useContext } from 'react';
import { builtInModuleMessages } from './moduleMessages.ts';
import type { ModuleMessages } from './moduleMessages.ts';
import type { Locale } from './pickerMessages.ts';

export interface ModuleCopy {
  // The page's language, which also formats sizes and numbers.
  locale: Locale;
  moduleMessages: ModuleMessages;
}

export const ModuleCopyContext = createContext<ModuleCopy | null>(null);

// The language of the copy for the host's code. The prop is typed to the codes the modules ship, and a page in
// JavaScript may still pass another, such as `ar-EG` from `navigator.language`: reading its copy threw
// "Cannot read properties of undefined (reading 'dir')" and React unmounted the page. A tag with a region is
// read as its language, as the Web Components' locale attribute reads it, so `ar-EG` gives the Arabic copy and
// its right to left layout. A code whose language the modules do not ship gets English and a console error
// that names the codes.
function shippedLocale(locale: string): Locale {
  const language = String(locale).trim().split(/[-_]/, 1)[0].toLowerCase();
  if (Object.hasOwn(builtInModuleMessages, language)) {
    return language as Locale;
  }
  console.error(`AI Connect speaks ${Object.keys(builtInModuleMessages).join(', ')}, not ${locale}.`);
  return 'en';
}

// The copy of a language, which is English when the host names none or a code the modules do not ship. The
// words the host sets replace the built in ones of that language. Both providers read the locale through here,
// so every other copy they look up by language reads a shipped code too.
export function moduleCopyOf(locale: Locale = 'en', overrides?: Partial<ModuleMessages>): ModuleCopy {
  const shipped = shippedLocale(locale);
  const builtIn = builtInModuleMessages[shipped];
  return { locale: shipped, moduleMessages: overrides ? { ...builtIn, ...overrides } : builtIn };
}

export function useModuleCopy(): ModuleCopy {
  const copy = useContext(ModuleCopyContext);
  if (!copy) {
    throw new Error('useModuleCopy must be used inside AiConnectProvider or PartsProvider');
  }
  return copy;
}
