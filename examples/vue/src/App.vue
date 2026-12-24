<!-- The bookshop's page: the connection to the visitor's AI above the chat that uses it. -->
<script setup lang="ts">
import BookChat from './components/BookChat.vue';
import ConnectButton from './components/ConnectButton.vue';
</script>

<template>
  <main>
    <h1>Books for every mood</h1>
    <ConnectButton />
    <BookChat />
  </main>
</template>

<style>
:root {
  color-scheme: light dark;
  font-family: system-ui, sans-serif;
  line-height: 1.5;
}

main {
  display: grid;
  gap: 1rem;
  max-width: 40rem;
  margin: 0 auto;
  padding: 2rem 1.25rem;
}

h1,
p,
ul {
  margin: 0;
}

button,
input {
  padding: 0.5rem 0.75rem;
  font: inherit;
}

.row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.5rem;
}

.row input {
  flex: 1;
  min-width: 0;
}

.tools {
  padding: 0;
  font-family: ui-monospace, monospace;
  font-size: 0.875rem;
  list-style: none;
}

.answer {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
</style>
