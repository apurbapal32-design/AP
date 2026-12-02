import { createAppServer } from './server/appFactory';

function parseCliOptions(argv: string[]) {
  let port: number | undefined;
  let host: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) port = parsed;
      i++;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isFinite(parsed) && parsed > 0) port = parsed;
    } else if (arg === '--host' && argv[i + 1]) {
      host = argv[i + 1];
      i++;
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
    }
  }
  return { port, host };
}

async function main() {
  const cli = parseCliOptions(process.argv.slice(2));
  const { stop } = await createAppServer({
    enableViteDev: process.env.NODE_ENV !== 'production',
    listen: true,
    port: cli.port,
    host: cli.host,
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
