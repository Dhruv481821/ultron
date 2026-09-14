import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const ultron = buildApp(config);

try {
  await ultron.app.listen({ host: config.host, port: config.port });
} catch (error) {
  ultron.app.log.error({ err: error }, 'ULTRON API startup failed');
  await ultron.close();
  process.exitCode = 1;
}
