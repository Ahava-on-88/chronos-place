import { createServer, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createNetServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === 'object') resolve(address.port);
        else reject(new Error('no port'));
      });
    });
  });

/** A fake OTLP collector. Whatever it receives is exactly what left the service. */
export async function startCollector(
  onTraces: (body: string) => void,
): Promise<{ endpoint: string; stop: () => void }> {
  const port = await freePort();
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      if (request.url === '/v1/traces') onTraces(Buffer.concat(chunks).toString('latin1'));
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  }).listen(port, '127.0.0.1');
  return {
    endpoint: `http://127.0.0.1:${String(port)}`,
    stop: () => {
      server.close();
    },
  };
}
