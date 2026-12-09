import { createProjectSActorMcpServer } from './actor-runtime.mjs';
import { runStdioServer } from './stdio.mjs';

try {
  const server = await createProjectSActorMcpServer();
  await runStdioServer({ server });
} catch {
  process.stderr.write('Project S actor MCP failed. Check the configured loopback origin and actor credential.\n');
  process.exitCode = 1;
}
