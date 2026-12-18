import { defineConfig } from 'drizzle-kit';

// Generates SQL migrations from src/db/schema.ts. No database connection is needed to generate.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './migrations',
  schemaFilter: ['safety'],
  // Kept outside the safety schema: the first migration creates that schema.
  migrations: { schema: 'drizzle', table: 'safety_migrations' },
});
