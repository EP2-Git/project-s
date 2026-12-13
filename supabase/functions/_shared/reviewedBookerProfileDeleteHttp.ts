import {
  PROJECT_S_V2_CONTRACT_MEDIA_TYPE, v2BookerProfileDeletedResponseSchema, v2UuidNode,
} from './.generated/contracts/dist/v2/index.js';
import { readPrincipalActionRequest } from './principalActionHttp.ts';
import { deleteReviewedBookerProfile } from './reviewedBookerProfiles.ts';
import {
  refuseStepUpHttp, reviewedProfileHttpProblem, stepUpHttpJson, type StepUpHttpOptions,
} from './stepUpHttpResponses.ts';

// Only the disposable proof constructs this handler. The host supplies the
// trusted binding and clients. Importing it does not enable a route.
export const createReviewedBookerProfileDeleteHandler = ({ binding, auth, rpc, now }: StepUpHttpOptions) =>
  async (request: Request): Promise<Response> => {
    const requestId = crypto.randomUUID();
    try {
      const url = new URL(request.url);
      const path = /^\/api\/v2\/authority\/booker-profiles\/([^/]+)\/delete(?![\s\S])/.exec(url.pathname);
      if (request.method !== 'POST' || !path) refuseStepUpHttp('NOT_FOUND');
      if (request.url.includes('?') || url.hash) refuseStepUpHttp('VALIDATION_ERROR');
      const profile = v2UuidNode.zod.safeParse(path[1]);
      if (!profile.success) refuseStepUpHttp('VALIDATION_ERROR');

      const { context, input } = await readPrincipalActionRequest(request, requestId, { binding, auth, now });
      const data = await deleteReviewedBookerProfile({ context, profileId: profile.data, input, binding, rpc });
      const result = v2BookerProfileDeletedResponseSchema.parse({ contractVersion: 2, requestId, data });
      return stepUpHttpJson(result, 200, PROJECT_S_V2_CONTRACT_MEDIA_TYPE);
    } catch (error) {
      return reviewedProfileHttpProblem(error, requestId);
    }
  };
