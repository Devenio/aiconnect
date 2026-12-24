// The modules playground: the bookshop's page with one interface module placed where a site would
// put it, under the playground's own bar that switches the form, the language, the theme and the mode of tool
// approval. Every form answers with the shop's tools served from memory, the catalog's search and the order, under the
// shop's guards, draws the books an answer names as the shop's own cards, and shows an order that waits for the
// visitor as the book's card with its copies. With a second factor picked, the shop adds its refund behind that factor
// and its deletion behind the store manager (secondFactor/secondFactorPolicy.ts). With `activity` in the address, a
// page the bar leaves stays in a hidden Activity, as Next.js keeps the pages a visitor left with Cache Components, and
// the bar shows it again as React kept it, its conversation in memory.

import { Activity, useEffect, useMemo, useState } from 'react';
import type { AiConnect, ApprovalSetting } from '@tensorpass/aiconnect';
import {
  AiChatInline, AiChatPage, AiChatPanel, AiChatPopup, AiConnectProvider, AiSearch, builtInModuleMessages,
} from '@tensorpass/aiconnect-react';
import '@fontsource/noto-sans-arabic/400.css';
import '@fontsource/noto-sans-arabic/700.css';
import '@fontsource/noto-sans-arabic/800.css';
import '@fontsource/noto-sans-hebrew/400.css';
import '@fontsource/noto-sans-hebrew/700.css';
import '@fontsource/noto-sans-hebrew/800.css';
import '@fontsource/reddit-mono/600.css';
import '@fontsource/reddit-sans/400.css';
import '@fontsource/reddit-sans/500.css';
import '@fontsource/reddit-sans/600.css';
import '@fontsource/reddit-sans/700.css';
import '@fontsource/reddit-sans/800.css';
import { BOOKS } from '../bookCatalog.ts';
import { SECOND_FACTOR_RULES, secondFactorPolicy } from '../secondFactor/secondFactorPolicy.ts';
import { shopTools, shopToolsWithActions } from '../shopTools.ts';
import { BookCard, bookResults, orderDetails } from './BookCards.tsx';
import { PlaygroundBar } from './PlaygroundBar.tsx';
import { readSettings, settingsSearch } from './playgroundSettings.ts';
import type { PlaygroundSettings } from './playgroundSettings.ts';
import { GUARDS, SHOP_COPY, SYSTEM } from './shopCopy.ts';
import type { ShopCopy } from './shopCopy.ts';
import './playground.css';

function usePageLanguage({ lang, theme }: PlaygroundSettings) {
  useEffect(() => {
    const root = document.documentElement;
    root.lang = lang;
    root.dir = builtInModuleMessages[lang].dir;
    root.dataset.aicTheme = theme;
  }, [lang, theme]);
}

function Shelf({ copy }: { copy: ShopCopy }) {
  return (
    <section className="shelf" aria-labelledby="shelf-title">
      <h2 id="shelf-title">{copy.shelf}</h2>
      <ul>
        {BOOKS.map((book) => <li key={book.title}><BookCard book={book} pages={copy.pages(book.pages)} /></li>)}
      </ul>
    </section>
  );
}

interface ShopPageProps {
  settings: PlaygroundSettings;
  copy: ShopCopy;
}

// The shop's approval: the mode alone, or with the second factor's rules and callbacks.
function useShopApproval({ approval, factor, cosignSeconds }: PlaygroundSettings): ApprovalSetting {
  return useMemo(() => (factor === 'none' ? approval : {
    mode: approval, rules: SECOND_FACTOR_RULES,
    ...secondFactorPolicy(factor, cosignSeconds ? cosignSeconds * 1000 : undefined),
  }), [approval, factor, cosignSeconds]);
}

function ShopPage({ settings, copy }: ShopPageProps) {
  const { form, attachments, factor } = settings;
  const approval = useShopApproval(settings);
  const renderToolResults = useMemo(() => bookResults(copy.pages), [copy]);
  const approvalDetails = useMemo(() => orderDetails(copy.pages), [copy]);
  const module = {
    system: SYSTEM, tools: factor === 'none' ? shopTools : shopToolsWithActions, guards: GUARDS, intro: copy.intro,
    suggestions: copy.suggestions,
    toolLabels: copy.toolLabels, renderToolResults, credit: true, approval, approvalDetails,
    ...(attachments ? { attachments: {} } : {}),
  };
  return (
    <>
      <header className="shop-head">
        <span className="shop-name">{copy.shopName}</span>
        {form === 'panel' ? <AiChatPanel {...module} /> : null}
        {form === 'page' ? <AiChatPage {...module} /> : null}
      </header>
      <main className="shop-main" data-form={form}>
        <section className="shop-hero">
          <h1>{copy.heading}</h1>
          <p>{copy.lede}</p>
          {form === 'search' ? <AiSearch {...module} /> : null}
        </section>
        {form === 'inline' ? <AiChatInline {...module} /> : null}
        <Shelf copy={copy} />
      </main>
      {form === 'popup' ? <AiChatPopup {...module} /> : null}
    </>
  );
}

// The page a choice of the bar builds anew: its form, its mode of approval and its second factor.
const pageOf = ({ form, approval, factor }: PlaygroundSettings) => `${form}:${approval}:${factor}`;

// With `activity` in the address, the pages the bar left, each with the settings it had, and `leave`, which the bar
// calls as it goes from one page to another. Without it, a page the bar leaves unmounts.
function useLeftPages() {
  const [keeps] = useState(() => new URLSearchParams(window.location.search).has('activity'));
  const [left, setLeft] = useState<PlaygroundSettings[]>([]);
  const leave = (from: PlaygroundSettings, to: PlaygroundSettings) => {
    if (keeps && pageOf(from) !== pageOf(to)) {
      setLeft((pages) => [...pages.filter((page) => ![pageOf(from), pageOf(to)].includes(pageOf(page))), from]);
    }
  };
  return { left, leave };
}

export function ModulesPlayground({ client }: { client: AiConnect }) {
  const [settings, setSettings] = useState(() => readSettings(window.location.search));
  usePageLanguage(settings);
  const { left, leave } = useLeftPages();
  const change = (next: Partial<PlaygroundSettings>) => {
    const merged = { ...settings, ...next };
    leave(settings, merged);
    setSettings(merged);
    // The address keeps its fragment, its history state and every parameter the playground does not write (#867).
    const { search, hash } = window.location;
    window.history.replaceState(window.history.state, '', `${settingsSearch(merged, search)}${hash}`);
  };
  const copy = SHOP_COPY[settings.lang];
  return (
    <div className="shop">
      <AiConnectProvider client={client} locale={settings.lang}>
        <PlaygroundBar settings={settings} onChange={change} />
        {[...left, settings].map((page) => (
          <Activity key={pageOf(page)} mode={page === settings ? 'visible' : 'hidden'}>
            <ShopPage settings={{ ...page, lang: settings.lang, theme: settings.theme }} copy={copy} />
          </Activity>
        ))}
      </AiConnectProvider>
    </div>
  );
}
