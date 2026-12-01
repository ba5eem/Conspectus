import { buildApp } from './app.ts';

const app = await buildApp();
await app.listen({ host: '0.0.0.0', port: 3000 });

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    app.close().then(() => process.exit(0), () => process.exit(1));
  });
}
