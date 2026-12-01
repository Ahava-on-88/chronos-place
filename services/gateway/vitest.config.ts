import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['test/**/*.integration.test.ts', 'test/**/*.privacy.test.ts'],
    testTimeout: 20_000,
    // graphql has no exports map: vite resolves its ES build, Node its CommonJS one. Inline
    // graphql-ws so it shares the gateway's copy, as it does under plain Node.
    server: { deps: { inline: ['graphql-ws'] } },
  },
});
