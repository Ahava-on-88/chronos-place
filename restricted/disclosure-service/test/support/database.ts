import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { loadConfig } from '@chronos/config';
import pg from 'pg';
import { z } from 'zod';

/** Same major version as the postgres-vault service in tools/docker-compose.yml. */
const IMAGE = 'postgres:17-alpine';

export interface TestDatabase {
  url: string;
  pool: pg.Pool;
  stop: () => Promise<void>;
}

/**
 * A fresh, empty database for a test file. Uses Testcontainers (needs Docker), or an existing
 * server when TEST_VAULT_POSTGRES_URL points at one (a database is created and dropped per file).
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const { TEST_VAULT_POSTGRES_URL: external } = loadConfig(
    z.object({ TEST_VAULT_POSTGRES_URL: z.string().optional() }),
  );
  if (external !== undefined && external !== '') {
    const name = `disclosure_test_${String(Date.now())}_${String(Math.floor(Math.random() * 1e6))}`;
    const admin = new pg.Client({ connectionString: external });
    await admin.connect();
    await admin.query(`create database ${name}`);
    await admin.end();
    const url = new URL(external);
    url.pathname = `/${name}`;
    const pool = new pg.Pool({ connectionString: url.toString() });
    return {
      url: url.toString(),
      pool,
      stop: async () => {
        await pool.end();
        const cleanup = new pg.Client({ connectionString: external });
        await cleanup.connect();
        await cleanup.query(`drop database if exists ${name}`);
        await cleanup.end();
      },
    };
  }

  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(IMAGE).start();
  const pool = new pg.Pool({ connectionString: container.getConnectionUri() });
  return {
    url: container.getConnectionUri(),
    pool,
    stop: async () => {
      await pool.end();
      await waitForConnectionsToClose(container.getConnectionUri());
      await container.stop();
    },
  };
}

/**
 * A pool resolves `end()` as soon as it has asked each connection to close, before the server has
 * let them go. Stopping the container in that moment ends them with 57P01 ("terminating
 * connection due to administrator command"), which Vitest reports as unhandled errors. So the
 * container waits, briefly, until no other connection is left.
 */
async function waitForConnectionsToClose(url: string, timeoutMs = 5_000): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const { rows } = await client.query<{ others: number }>(
        `select count(*)::int as others from pg_stat_activity
          where pid <> pg_backend_pid() and backend_type = 'client backend'`,
      );
      if ((rows[0]?.others ?? 0) === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    await client.end();
  }
}
