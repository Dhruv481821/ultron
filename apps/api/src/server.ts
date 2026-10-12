import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const ultron = buildApp(config);

try {
  await ultron.app.listen({ host: config.host, port: config.port });

  // Only the file location is logged, never the token (ADR-017).
  ultron.app.log.info(
    { apiTokenPath: config.apiTokenPath },
    'Authenticated API calls need the token stored in this file'
  );
} catch (error) {
  ultron.app.log.error({ err: error }, 'ULTRON API startup failed');
  await ultron.close();
  process.exitCode = 1;
}
