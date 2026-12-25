// The step a visitor without the wallet sees, in the connect window and in the modules: the words and the links
// for the route the client read for this device. A computer adds the wallet to its browser; Safari on an
// iPhone gets the AI Wallet app, and on an iPad presenting as a Mac the app's browser too; another iPhone browser
// opens the page again in Safari or in the app; Chrome and the other Chromium browsers of Android use the
// TensorPass app, whose button runs the client's hand over.
// When such a browser blocks the site from apps on the phone (`AiConnect.localAccess`), the step tells the
// visitor how to allow it in place of a button that cannot connect, and before the browser asked, to tap Allow.

import { useCallback, useSyncExternalStore } from 'react';
import type { AiConnect, LocalAccess, WalletHost, WalletRoute } from '@tensorpass/aiconnect';
import { alreadyAddedLine, installLabel, installText } from './messages.ts';
import type { PickerMessages } from './messages.ts';

export interface WalletLink {
  label: string;
  href: string;
  // The install pages open beside the site. A hand over stays in the tab, since iOS follows a universal link
  // or the Safari scheme only from a tap that opens it in place.
  newTab: boolean;
  // Every link after the first is a second choice.
  secondary: boolean;
  // The store install link carries the marks of the plans the wallet answers with.
  marks: boolean;
}

export interface WalletStep {
  title: string;
  text: string;
  // In Safari, on a Mac as on an iPhone, the line for a visitor who already added the wallet: Safari runs it
  // only on the sites the visitor allowed, so this site cannot find it until it is allowed on every website.
  aside?: string;
  links: WalletLink[];
  // The label of the button that hands the page's session to the TensorPass app (`AiConnect.handOverToApp`).
  handOver?: string;
}

function link(label: string, href: string, newTab: boolean, secondary = false): WalletLink {
  return { label, href, newTab, secondary, marks: false };
}

function androidStep(access: LocalAccess, messages: PickerMessages): WalletStep {
  const { android } = messages;
  if (access === 'denied') {
    return { title: android.blockedTitle, text: android.blockedText, links: [] };
  }
  return {
    title: android.title,
    text: android.text,
    aside: access === 'prompt' ? android.allowLine : undefined,
    links: [],
    handOver: android.button,
  };
}

export function walletStep(route: WalletRoute, messages: PickerMessages, access: LocalAccess = 'unknown'): WalletStep {
  const { phone } = messages;
  switch (route.kind) {
    case 'install':
      return {
        title: messages.installTitle,
        text: installText(messages, route.browser),
        aside: alreadyAddedLine(messages, route.browser),
        links: [{ ...link(installLabel(messages, route.browser), route.url, true), marks: true }],
      };
    case 'iphoneSafari': {
      const links = [link(phone.appButton, route.appUrl, true)];
      if (route.appBrowserUrl) {
        links.push(link(phone.appBrowserButton, route.appBrowserUrl, false, true));
      }
      // Safari on an iPad, which presents as a Mac and so has `appBrowserUrl`, keeps a button for extensions beside the
      // address, as on a Mac. An iPhone lists them in the Page Menu alone.
      const iphoneLine = route.appBrowserUrl ? undefined : phone.alreadyAdded;
      const aside = iphoneLine ?? messages.safariAlreadyAdded;
      return { title: phone.appTitle, text: phone.appText, aside, links };
    }
    case 'androidApp':
      return androidStep(access, messages);
    case 'iphoneBrowser':
      if (!route.safariUrl) {
        return {
          title: phone.appOnlyTitle,
          text: phone.appOnlyText,
          links: [link(phone.appBrowserButton, route.appUrl, false)],
        };
      }
      return {
        title: phone.switchTitle,
        text: phone.switchText,
        links: [
          link(phone.safariButton, route.safariUrl, false),
          link(phone.appBrowserButton, route.appUrl, false, true),
        ],
      };
  }
}

/** The attributes of a link of the step: a new tab for an install page, the same tab for a hand over. */
export function linkTarget(walletLink: WalletLink): { target?: string; rel?: string } {
  return walletLink.newTab ? { target: '_blank', rel: 'noreferrer' } : {};
}

/**
 * Where the wallet the page names runs: the one found, and before any is found the TensorPass app over the local
 * connection in Chrome and the other Chromium browsers of Android, the only wallet they reach; null otherwise.
 */
export function namedWalletHost(found: WalletHost | null, route: WalletRoute): WalletHost | null {
  return found ?? (route.kind === 'androidApp' ? 'local' : null);
}

/** Whether the browser lets the site reach the TensorPass app, kept current as the visitor changes it. */
export function useLocalAccess(client: AiConnect): LocalAccess {
  const subscribe = useCallback((listener: () => void) => client.onLocalAccessChange(listener), [client]);
  return useSyncExternalStore(subscribe, () => client.localAccess, () => 'unknown');
}
