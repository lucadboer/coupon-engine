// Starts the service: the SQLite file, the real clock and the HTTP server.

import { createServer } from 'node:http';
import { createApp } from './app.ts';
import { openStore } from './store.ts';

const port = Number(process.env.PORT ?? 3000);
const dbPath = process.env.DB_PATH ?? 'coupons.db';

const store = openStore(dbPath);
const server = createServer(createApp(store, () => new Date()));

// The most likely start-up problem on someone else's laptop.
server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error(`Port ${port} is already in use. Start on another port, for example: PORT=4000 npm start`);
  process.exit(1);
});

server.listen(port, () => {
  console.log(`Coupon engine running at http://localhost:${port} (database: ${dbPath})`);
});
