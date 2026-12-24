// Vite serves the page and, beside it, the bookshop's MCP server at /api/mcp, in development and in preview. The page
// and its tools share one origin, so the browser needs no CORS setup.

import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import type { Connect, Plugin } from 'vite';
import { handleMcp } from './server/bookshop.ts';

const serveMcp: Connect.NextHandleFunction = (request, response, next) => {
  handleMcp(request, response).catch(next);
};

function bookshopTools(): Plugin {
  return {
    name: 'bookshop-tools',
    configureServer: ({ middlewares }) => {
      middlewares.use('/api/mcp', serveMcp);
    },
    configurePreviewServer: ({ middlewares }) => {
      middlewares.use('/api/mcp', serveMcp);
    },
  };
}

export default defineConfig({ plugins: [vue(), bookshopTools()] });
