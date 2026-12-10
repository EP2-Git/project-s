import { ProjectSApplicationError } from '@project-s/application';
import { ActorCredentialError, authenticatePrincipal } from './actorCredentials.ts';
import { parseRequestBody } from './requestBody.ts';
import { refuseStepUpHttp, type StepUpHttpOptions } from './stepUpHttpResponses.ts';

export const readPrincipalActionRequest = async (
  request: Request,
  requestId: string,
  { binding, auth, now }: Pick<StepUpHttpOptions, 'binding' | 'auth' | 'now'>,
) => {
  // A browser must match the configured app origin. Non-browser clients can
  // omit Origin. Both authenticate with a freshly verified account bearer.
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== binding.audience) refuseStepUpHttp('FORBIDDEN');
  const mediaType = (request.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
  if (!['application/json', 'application/vnd.project-s.v2+json'].includes(mediaType)) {
    refuseStepUpHttp('VALIDATION_ERROR');
  }

  const context = await authenticatePrincipal({
    authorization: request.headers.get('authorization'),
    requestId, transport: 'http', binding, auth, now,
  });
  try {
    const input = await parseRequestBody(request);
    return { context, input };
  } catch (error) {
    if (error instanceof ProjectSApplicationError && error.code === 'VALIDATION_ERROR' &&
        (error.status === 400 || error.status === 413)) {
      // The response mapper supplies operation-specific text for known codes.
      throw new ActorCredentialError('VALIDATION_ERROR', error.status, 'Invalid request body.');
    }
    throw error;
  }
};
