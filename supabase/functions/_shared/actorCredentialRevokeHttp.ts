import {
  PROJECT_S_V2_CONTRACT_MEDIA_TYPE, v2ActorRevokedResponseSchema, v2ActorRevokeInputSchema, v2UuidNode,
} from './.generated/contracts/dist/v2/index.js';
import { revokeActorCredential } from './actorCredentials.ts';
import { readPrincipalActionRequest } from './principalActionHttp.ts';
import {
  actorCredentialHttpProblem, refuseStepUpHttp, stepUpHttpJson, type StepUpHttpOptions as PrincipalHttpOptions,
} from './stepUpHttpResponses.ts';

// Constructed explicitly by the disposable proof. Route enablement requires
// separate review, and the factory receives its authority binding from its host.
export const createActorCredentialRevokeHandler = ({ binding, auth, rpc, now }: PrincipalHttpOptions) =>
  async (request: Request): Promise<Response> => {
    const requestId = crypto.randomUUID();
    try {
      const url = new URL(request.url);
      const path = /^\/api\/v2\/authority\/actors\/([^/]+)\/revoke(?![\s\S])/.exec(url.pathname);
      if (request.method !== 'POST' || !path) refuseStepUpHttp('NOT_FOUND');
      if (request.url.includes('?') || url.hash) refuseStepUpHttp('VALIDATION_ERROR');
      const actor = v2UuidNode.zod.safeParse(path[1]);
      if (!actor.success) refuseStepUpHttp('VALIDATION_ERROR');

      const { context, input } = await readPrincipalActionRequest(request, requestId, { binding, auth, now });
      const body = v2ActorRevokeInputSchema.safeParse(input);
      if (!body.success) refuseStepUpHttp('VALIDATION_ERROR');
      const data = await revokeActorCredential({
        context, actorId: actor.data, expectedRevision: body.data.expectedRevision, binding, rpc,
      });
      const result = v2ActorRevokedResponseSchema.parse({ contractVersion: 2, requestId, data });
      return stepUpHttpJson(result, 200, PROJECT_S_V2_CONTRACT_MEDIA_TYPE);
    } catch (error) {
      return actorCredentialHttpProblem(error, requestId);
    }
  };
