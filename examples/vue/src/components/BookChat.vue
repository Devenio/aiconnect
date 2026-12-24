<!-- The question box and the last answer, with each search the model ran in the catalog. -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { answeringState, McpToolSource } from '@tensorpass/aiconnect';
import { useConnection } from '../aiConnect.ts';
import { useChat } from '../useChat.ts';

const SYSTEM = 'You recommend books from this site\'s catalog. Always search the catalog before recommending. '
  + 'Answer in the visitor\'s language.';

// Built once: the source keeps its connection to the MCP server from one question to the next.
const tools = new McpToolSource('/api/mcp', 'Bookshop');

const state = useConnection();
// The connected account or, on a site with a site key, TensorPass's free answers while the visitor has some left.
const connection = computed(() => answeringState(state.value));
const { answer, toolCalls, busy, error, ask, stop } = useChat(SYSTEM, tools);
const question = ref('A calm book for tonight');

// The question stays in its box, above its answer and ready to send again after a failure.
function submit(): void {
  if (connection.value && question.value.trim()) {
    void ask(connection.value.session, question.value.trim());
  }
}
</script>

<template>
  <!-- The form stays while an answer runs, so a visitor who disconnects meanwhile can still stop it. -->
  <form v-if="connection || busy" @submit.prevent="submit">
    <label for="question">Your question</label>
    <div class="row">
      <input id="question" v-model="question" autocomplete="off" />
      <button v-if="busy" type="button" @click="stop">Stop</button>
      <button v-else type="submit" :disabled="!question.trim()">Ask</button>
    </div>
  </form>
  <p v-else>Connect your AI to ask for a book that fits your mood.</p>
  <ul v-if="toolCalls.length" class="tools">
    <!-- A model may give two calls of one question the same id, so the index is the key. -->
    <li v-for="(call, index) in toolCalls" :key="index">{{ call.name }} {{ JSON.stringify(call.arguments) }}</li>
  </ul>
  <p class="answer" aria-live="polite" :aria-busy="busy">{{ answer }}</p>
  <p v-if="error" role="alert">{{ error }}</p>
</template>
