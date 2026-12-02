import { createAppServer } from './server/appFactory';

async function main() {
  const { stop } = await createAppServer({
    enableViteDev: process.env.NODE_ENV !== 'production',
    listen: true,
    assetBaseDirs: [process.cwd()],
  });

  const handleSignal = () => {
    stop()
      .catch(() => {})
      .finally(() => process.exit(0));
  };

  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);
}

main().catch((err) => {
  console.error('[Server] Fatal startup error:', err);
  process.exit(1);
});
