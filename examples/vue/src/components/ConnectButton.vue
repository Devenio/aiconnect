<!-- The connection to the visitor's AI, with the next step of each state. A visitor without AI Wallet can add it to the
  browser or sign in on the page. -->
<script setup lang="ts">
import { WEB_ACCOUNT_NAMES } from '@tensorpass/aiconnect';
import { client, useConnection } from '../aiConnect.ts';

const state = useConnection();
</script>

<template>
  <!-- One status region for every state: a screen reader announces a change in a region that was there before it. -->
  <div role="status">
    <p v-if="state.status === 'checking'">Looking for AI Wallet…</p>
    <template v-else-if="state.status === 'noWallet'">
      <p>
        <a :href="client.installUrl" target="_blank" rel="noreferrer">Add AI Wallet</a> to your browser and reload this
        page, or sign in here.
      </p>
      <p v-if="state.signInFailure">The sign in did not go through: {{ state.signInFailure.message }}</p>
      <div class="row">
        <button v-for="account in client.webAccounts" :key="account" type="button" @click="client.signIn(account)">
          Sign in with {{ WEB_ACCOUNT_NAMES[account] }}
        </button>
      </div>
    </template>
    <p v-else-if="state.status === 'signingIn'">
      Finish signing in to {{ WEB_ACCOUNT_NAMES[state.account] }} in its window.
      <button type="button" @click="client.cancelSignIn()">Cancel</button>
    </p>
    <p v-else-if="state.status === 'connecting'">Approve this site in the AI Wallet window.</p>
    <p v-else-if="state.status === 'connected'">
      Connected with {{ state.providerName }}
      <button type="button" @click="client.disconnect()">Disconnect</button>
    </p>
    <p v-else>
      {{ state.status === 'error' ? state.message : 'Use your own AI on this site.' }}
      <button type="button" @click="client.connect()">Connect your AI</button>
    </p>
  </div>
</template>
