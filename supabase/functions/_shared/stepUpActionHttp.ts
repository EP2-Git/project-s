import {
  v2StepUpApprovedResponseSchema, v2StepUpRevokedResponseSchema, v2UuidNode,
} from './.generated/contracts/dist/v2/index.js';
import { approveStepUpReview, revokeStepUpReview } from './mandateControls.ts';
import { readPrincipalActionRequest } from './principalActionHttp.ts';
import {
  refuseStepUpHttp, stepUpHttpJson, stepUpHttpProblem, type StepUpHttpOptions,
} from './stepUpHttpResponses.ts';

// Unwired action factory, separate from the read-only review handler. These
// trusted server dependencies are never derived from request data. Importing
// this module does not serve a route or enable authority issuance or booking.
export const createStepUpActionHandler = ({ binding, auth, rpc, now }: StepUpHttpOptions) =>
  async (request: Request): Promise<Response> => {
    const requestId = crypto.randomUUID();
    try {
      const url = new URL(request.url);
      const path = /^\/api\/v2\/authority\/step-ups\/([^/]+)\/(approve|revoke)(?![\s\S])/.exec(url.pathname);
      if (request.method !== 'POST' || !path) refuseStepUpHttp('NOT_FOUND');
      if (request.url.includes('?') || url.hash) refuseStepUpHttp('VALIDATION_ERROR');
      const review = v2UuidNode.zod.safeParse(path[1]);
      if (!review.success) refuseStepUpHttp('VALIDATION_ERROR');

      const { context, input } = await readPrincipalActionRequest(request, requestId, { binding, auth, now });

      // Action adapters validate the exact input and SQL revalidates live
      // ownership/state. Do not preflight through the pending-only GET: that
      // would reject eligible exact approval retries and valid revocations.
      if (path[2] === 'approve') {
        const data = await approveStepUpReview({ context, reviewId: review.data, input, binding, rpc });
        const body = v2StepUpApprovedResponseSchema.parse({ contractVersion: 2, requestId, data });
        return stepUpHttpJson(body, 200, 'application/vnd.project-s.v2+json');
      }
      const data = await revokeStepUpReview({ context, reviewId: review.data, input, binding, rpc });
      const body = v2StepUpRevokedResponseSchema.parse({ contractVersion: 2, requestId, data });
      return stepUpHttpJson(body, 200, 'application/vnd.project-s.v2+json');
    } catch (error) {
      return stepUpHttpProblem(error, requestId);
    }
  };
