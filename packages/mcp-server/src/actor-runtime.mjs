import { createProjectSMcpProtocolServer } from './server.mjs';

const serverInfo = Object.freeze({ name: 'project-s-actor-mcp', version: '0.1.0-prealpha' });
const instructions = 'Prepare a booking under the configured actor permission. '
  + 'Share a returned approval link with the approver, then check that review before using its approved preparation. '
  + 'Preparation does not hold a slot. If a booking result is uncertain, repeat only the exact request with the same retry key.';

const loopbackOrigin = (value) => {
  let url;
  try { url = new URL(value); } catch { throw new TypeError('A loopback actor origin is required.'); }
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      (value !== url.origin && value !== url.origin + '/')) {
    throw new TypeError('Use an exact HTTP or HTTPS loopback actor origin.');
  }
  return url.origin;
};

const makeTool = ({
  name, title, description, input, output, problem, readOnly = false, idempotent = true, execute,
}) => ({
  name,
  title,
  description,
  inputSchema: input.jsonSchema,
  outputSchema: { oneOf: [output.jsonSchema, problem.envelope.jsonSchema] },
  annotations: {
    title,
    readOnlyHint: readOnly,
    destructiveHint: false,
    idempotentHint: idempotent,
    openWorldHint: false,
  },
  parseInput: (value) => input.zod.safeParse(value),
  parseProblem: (value) => problem.body.zod.safeParse(value),
  execute,
});

export const createProjectSActorMcpServer = async ({ environment = process.env, fetch = globalThis.fetch } = {}) => {
  const origin = loopbackOrigin(environment.PROJECT_S_ACTOR_ORIGIN);
  const credential = environment.PROJECT_S_ACTOR_CREDENTIAL;
  const [{ objectNode }, v2, { createProjectSActorClient }] = await Promise.all([
    import('@project-s/contracts'), import('@project-s/contracts/v2'), import('@project-s/sdk/actor'),
  ]);
  const client = createProjectSActorClient({ origin, credential, fetch });
  const problem = { body: v2.v2ProblemNode, envelope: v2.v2ProblemEnvelopeNode };

  const tools = [
    makeTool({
      name: 'project_s_prepare_delegated_booking_v2',
      title: 'Prepare a delegated booking',
      description: 'Prepare an exact meeting or get a link for human approval. This does not reserve the time.',
      input: v2.v2PrepareBookingInputNode,
      output: v2.v2PrepareBookingResponseNode,
      problem, idempotent: false,
      execute: (input, signal) => client.prepareBooking(input, { signal }),
    }),
    makeTool({
      name: 'project_s_get_delegated_step_up_v2',
      title: 'Check booking approval',
      description: 'Read the status of the original approval request and get its preparation if approved.',
      input: objectNode({ reviewId: v2.v2UuidNode }),
      output: v2.v2DelegatedStepUpResponseNode,
      problem, readOnly: true,
      execute: ({ reviewId }, signal) => client.getStepUp(reviewId, { signal }),
    }),
    makeTool({
      name: 'project_s_create_delegated_booking_v2',
      title: 'Create a delegated booking',
      description: 'Book the prepared meeting once, subject to current permission and availability. Reuse the same key on an exact retry.',
      input: v2.v2CreateBookingInputNode,
      output: v2.v2CreateBookingResponseNode,
      problem,
      execute: (input, signal) => client.createBooking(input, { signal }),
    }),
    makeTool({
      name: 'project_s_get_delegated_receipt_v2',
      title: 'Read a booking receipt',
      description: 'Retrieve a confirmed booking receipt that belongs to the configured actor.',
      input: objectNode({ receiptId: v2.v2UuidNode }),
      output: v2.v2CreateBookingResponseNode,
      problem, readOnly: true,
      execute: ({ receiptId }, signal) => client.getReceipt(receiptId, { signal }),
    }),
  ];

  return createProjectSMcpProtocolServer({
    tools, contractVersion: 2, serverInfo, instructions, cacheScope: 'private', ttlMs: 0,
  });
};
