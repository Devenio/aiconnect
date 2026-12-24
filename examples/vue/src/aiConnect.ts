// The page's one AiConnect client, and its connection state as a Vue ref.

import { onScopeDispose, shallowRef } from 'vue';
import { AiConnect } from '@tensorpass/aiconnect';

// In a browser the client looks for AI Wallet right away, and connects a site the visitor approved before.
export const client = new AiConnect({ siteKey: import.meta.env.VITE_TENSORPASS_SITE_KEY });

// The state follows the client until the component unmounts. A shallowRef keeps the object as the client built it,
// since it holds the session.
export function useConnection() {
  const state = shallowRef(client.state);
  onScopeDispose(client.subscribe((next) => {
    state.value = next;
  }));
  return state;
}
