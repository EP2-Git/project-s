import {
  BodyTooLargeError, PROJECT_S_PROBLEM_MEDIA_TYPE, PROJECT_S_PUBLIC_RESPONSE_MAX_BYTES, readBoundedText,
} from '@project-s/contracts';
import {
  PROJECT_S_V2_CONTRACT_MEDIA_TYPE, v2CreateBookingInputSchema, v2CreateBookingResponseSchema,
  v2DelegatedStepUpResponseSchema, v2PrepareBookingInputSchema, v2PrepareBookingResponseSchema,
  v2ProblemEnvelopeSchema, v2UuidNode,
  type V2CreateBookingInput, type V2PrepareBookingInput, type V2Problem,
} from '@project-s/contracts/v2';
import type { z } from 'zod';
import { ProjectSProtocolError, ProjectSTransportError, type ProjectSFetch } from './client.js';

export type ProjectSActorClientOptions = Readonly<{
  origin: string;
  credential: string;
  fetch?: ProjectSFetch;
}>;

export type ProjectSActorRequestOptions = Readonly<{ signal?: AbortSignal }>;

export class ProjectSActorApiError extends Error {
  readonly name = 'ProjectSActorApiError';

  constructor(
    public readonly problem: V2Problem,
    public readonly responseStatus: number,
  ) {
    super(`Project S refused the actor request (${problem.code}).`);
  }
}

const preparePath = '/api/v2/delegated/bookings/prepare';
const protocolError = (status: number) =>
  new ProjectSProtocolError('Project S returned an invalid actor response.', status, null);

const normalizeOrigin = (value: string): string => {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new TypeError('A Project S origin is required.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.pathname !== '/' || url.href !== url.origin + '/') {
    throw new TypeError('Use an HTTPS Project S origin or an HTTP loopback origin.');
  }
  return url.origin;
};

const parseInput = <TSchema extends z.ZodType>(schema: TSchema, input: unknown): z.infer<TSchema> => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new TypeError('Invalid Project S actor request.');
  return parsed.data;
};

const readActorJson = async (response: Response, signal?: AbortSignal): Promise<unknown> => {
  let text: string;
  try {
    text = await readBoundedText(response.body, PROJECT_S_PUBLIC_RESPONSE_MAX_BYTES, {
      declaredLength: response.headers.get('content-length'), signal,
    });
  } catch (error) {
    if (error instanceof BodyTooLargeError) throw protocolError(response.status);
    throw new ProjectSTransportError('Could not read the Project S actor response.');
  }
  try { return JSON.parse(text) as unknown; }
  catch { throw protocolError(response.status); }
};

export const createProjectSActorClient = (options: ProjectSActorClientOptions) => {
  const origin = normalizeOrigin(options.origin);
  // A 32-byte unpadded base64url secret has two zero bits in the final symbol.
  const credential = /^psa2\.([0-9a-f-]{36})\.[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048](?![\s\S])/.exec(options.credential);
  if (!credential || !v2UuidNode.zod.safeParse(credential[1]).success) {
    throw new TypeError('A Project S actor credential is required.');
  }
  const authorization = `Bearer ${credential[0]}`;
  const fetcher = options.fetch ?? globalThis.fetch?.bind(globalThis);
  if (!fetcher) throw new TypeError('A fetch implementation is required.');

  const request = async <TSchema extends z.ZodType>(
    path: string, expectedStatus: 200 | 201, schema: TSchema,
    body: object | undefined, requestOptions?: ProjectSActorRequestOptions,
  ): Promise<z.infer<TSchema>> => {
    const headers = new Headers({
      authorization, accept: `${PROJECT_S_V2_CONTRACT_MEDIA_TYPE}, ${PROJECT_S_PROBLEM_MEDIA_TYPE}`,
    });
    if (body !== undefined) headers.set('content-type', PROJECT_S_V2_CONTRACT_MEDIA_TYPE);
    let response: Response;
    try {
      response = await fetcher(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: requestOptions?.signal,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ProjectSTransportError('Could not reach the Project S actor service.');
    }

    const expectedMedia = response.ok ? PROJECT_S_V2_CONTRACT_MEDIA_TYPE : PROJECT_S_PROBLEM_MEDIA_TYPE;
    const media = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (media !== expectedMedia || (response.ok && response.status !== expectedStatus)) {
      void response.body?.cancel().catch(() => {});
      throw protocolError(response.status);
    }
    const payload = await readActorJson(response, requestOptions?.signal);
    if (!response.ok) {
      const parsed = v2ProblemEnvelopeSchema.safeParse(payload);
      if (!parsed.success || parsed.data.error.status !== response.status) throw protocolError(response.status);
      const problem = parsed.data.error;
      if (problem.stepUp && (path !== preparePath || new URL(problem.stepUp.reviewUrl).origin !== origin)) {
        throw protocolError(response.status);
      }
      throw new ProjectSActorApiError(problem, response.status);
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw protocolError(response.status);
    return parsed.data;
  };

  return Object.freeze({
    async prepareBooking(input: V2PrepareBookingInput, requestOptions?: ProjectSActorRequestOptions) {
      const booking = parseInput(v2PrepareBookingInputSchema, input);
      const result = await request(preparePath, 200, v2PrepareBookingResponseSchema, booking, requestOptions);
      const { summary } = result.data;
      if (summary.username !== booking.username || summary.meetingTypeId !== booking.meetingTypeId ||
          summary.startAt !== booking.startAt) throw protocolError(200);
      return result;
    },
    async getStepUp(reviewId: string, requestOptions?: ProjectSActorRequestOptions) {
      const id = parseInput(v2UuidNode.zod, reviewId);
      const result = await request(`/api/v2/delegated/step-ups/${id}`, 200, v2DelegatedStepUpResponseSchema,
        undefined, requestOptions);
      if (result.data.reviewId !== id) throw protocolError(200);
      return result;
    },
    async createBooking(input: V2CreateBookingInput, requestOptions?: ProjectSActorRequestOptions) {
      return request('/api/v2/delegated/bookings', 201, v2CreateBookingResponseSchema,
        parseInput(v2CreateBookingInputSchema, input), requestOptions);
    },
    async getReceipt(receiptId: string, requestOptions?: ProjectSActorRequestOptions) {
      const id = parseInput(v2UuidNode.zod, receiptId);
      const result = await request(`/api/v2/delegated/receipts/${id}`, 200, v2CreateBookingResponseSchema,
        undefined, requestOptions);
      if (result.data.receiptId !== id) throw protocolError(200);
      return result;
    },
  });
};

export type ProjectSActorClient = ReturnType<typeof createProjectSActorClient>;
