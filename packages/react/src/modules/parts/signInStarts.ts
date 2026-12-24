// SignInStarts follows the sign ins to a web account a module sees start, for the question and the free answer
// that wait there for the visitor's AI (useModuleChat.ts). They go on with the wallet, with TensorPass's free answers,
// with a sign in the module saw start while it was shown, and with the sign in the page found as it loaded. A sign in
// the site's own code starts shows on the page as a module's does, with AI Wallet installed or not (client.ts of the
// core), so the module sees it start too. A module does not see the sign ins of another tab, those of the pages that
// came after it in the tab before Back gave it back, or those of another page while React kept it hidden. The module
// cannot tell any of them from the next visitor's, so the wait ends there and nothing of it goes out. A visitor who
// left a module and signed in elsewhere asks again once back.

import type { ConnectionState } from '@tensorpass/aiconnect';

export class SignInStarts {
  // last holds the status of the last state the module saw, and null once the module was hidden.
  private last: ConnectionState['status'] | null = null;
  // started turns on once the module shows a sign in in progress, and off once a web account connects or the module is
  // hidden. A sign in whose page lost the focus while the provider's page was open shows the wallet missing, or the
  // wallet's own state, before it connects.
  private started = false;
  // seen holds the id of the sign in the module saw start and connect, or of the one the page loaded with.
  private seen: string | undefined;

  /** see reads a state the module shows. Each listener of the client may give it the same state. */
  see(state: ConnectionState): void {
    if (state.status === 'connected' && state.account && (this.started || this.last === 'checking')) {
      this.started = false;
      this.seen = state.signInId;
    }
    if (state.status === 'signingIn') {
      this.started = true;
    }
    this.last = state.status;
  }

  /** unseen reads a state the module shows and answers whether it connects a sign in the module did not see start. */
  unseen(state: ConnectionState): boolean {
    this.see(state);
    return state.status === 'connected' && state.account !== undefined
      && (this.seen === undefined || state.signInId !== this.seen);
  }

  /** The page left, or React hid the module: the module sees none of the sign ins until it is shown again. */
  hide(): void {
    this.last = null;
    this.started = false;
    this.seen = undefined;
  }
}
