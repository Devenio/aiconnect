// The tab the plan offer sends to TensorPass's billing page, opened during the visitor's click.

import { androidBrowserOf, type PlanAccess } from '@tensorpass/aiconnect';

// Opened empty during the click, so the browser lets it open; null where the browser blocks it. Android's
// WebView opens no window unless its app supports several (`WebSettings.setSupportMultipleWindows`, off by
// default): `window.open` returns the page's own window there and starts taking the page to
// `about:blank#blocked`. `stop` cancels that navigation, and the page itself goes to the billing page, as it
// does where the tab is blocked, as `openSignInWindow` in the core package does for a sign in.
// An app that turns several windows on, as Flutter's webview_flutter does for every WebView it creates,
// answers `window.open` with a window of its own that the app may never show, or may drop before TensorPass
// gives the billing address, and the checkout then does nothing. So an Android WebView opens no tab, and the
// page itself goes to the billing page.
function openTab(): Window | null {
  if (androidBrowserOf(navigator.userAgent, navigator.platform) === 'webview') {
    return null;
  }
  const opened = window.open('', '_blank');
  if (opened !== window) {
    return opened;
  }
  window.stop();
  return null;
}

// Sends the tab to the billing page once TensorPass gives its address. The tab gets no handle on the site's
// page. A failed read closes the tab it opened, never the site's own page.
export function openBillingPage(access: PlanAccess, plan: string): Promise<void> {
  const tab = openTab();
  if (tab) {
    tab.opener = null;
  }
  return access.billingPage(plan).then((url) => {
    if (tab) {
      tab.location.href = url;
    } else {
      location.assign(url);
    }
  }, (error: unknown) => {
    tab?.close();
    throw error;
  });
}
