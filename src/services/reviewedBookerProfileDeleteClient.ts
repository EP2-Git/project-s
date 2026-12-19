import {
  v2BookerProfileDeleteInputSchema, v2BookerProfileDeletedResponseSchema,
  type V2BookerProfileDeleteInput, type V2BookerProfileDeletedData,
} from '@project-s/contracts/v2';
import {
  createPrivatePrincipalAction, PrincipalActionClientError,
  type PrincipalActionClientOptions, type PrincipalActionErrorKind,
} from './privatePrincipalActionClient.ts';

export interface ReviewedBookerProfileDeleteClient {
  remove(profileId: string, input: V2BookerProfileDeleteInput, signal?: AbortSignal): Promise<V2BookerProfileDeletedData>;
}

const messages: Record<PrincipalActionErrorKind, string> = {
  authentication: 'Sign in to remove this reviewed profile.',
  unavailable: 'This reviewed profile is not available.',
  busy: 'The service is busy. Retry the same request shortly.',
  uncertain: 'We have not received a verified result yet.',
};

export class ReviewedBookerProfileDeleteClientError extends PrincipalActionClientError {
  constructor(kind: PrincipalActionErrorKind, retryAfterSeconds?: number) {
    super('ReviewedBookerProfileDeleteClientError', messages[kind], kind, retryAfterSeconds);
  }
}

/** Private owner control only; construction does not enable a route or instance. */
export const createReviewedBookerProfileDeleteClient = (options: PrincipalActionClientOptions): ReviewedBookerProfileDeleteClient => ({
  remove: createPrivatePrincipalAction<V2BookerProfileDeleteInput, V2BookerProfileDeletedData>(options, {
    path: (id) => `/api/v2/authority/booker-profiles/${id}/delete`,
    input: v2BookerProfileDeleteInputSchema, response: v2BookerProfileDeletedResponseSchema,
    matches: (data, id) => data.profileId === id,
    Error: ReviewedBookerProfileDeleteClientError,
  }),
});
