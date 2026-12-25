const unavailable = (status) => new Response(null, {
  status,
  headers: {
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  },
});

const id = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ownerReviewPath = new RegExp(`^/api/v2/authority/step-ups/${id}$`);
const ownerDecisionPath = new RegExp(`^/api/v2/authority/step-ups/${id}/(?:approve|revoke)$`);
const actorStepUpPath = new RegExp(`^/api/v2/delegated/step-ups/${id}$`);
const actorReceiptPath = new RegExp(`^/api/v2/delegated/receipts/${id}$`);
const reviewDestination = new RegExp(`^/authority/review#review=${id}(?![\\s\\S])`);

/**
 * Internal routing for one disposable approval run. The operator supplies scope
 * only after backend admission. Match operation shapes here so sign-in and
 * refusal do not expose which reference the operator selected.
 */
export const createLocalApprovalDemoRoutes = ({
  browserAssets, readReview, decideReview, readStepUp, prepareBooking, commitBooking, readReceipt,
}) => (request, scope) => {
  if (!scope) return unavailable(503);
  const { origin, reviewId } = scope;
  const url = new URL(request.url);
  if (url.origin !== origin || url.username || url.password || request.url.includes('#')) return unavailable(404);

  const { pathname } = url;
  const { method } = request;
  const hasQuery = request.url.includes('?');
  if (method === 'GET' || method === 'HEAD') {
    const returnTo = url.searchParams.get('returnTo');
    const login = reviewId && pathname === '/login' &&
      reviewDestination.test(returnTo ?? '') && url.search === `?${new URLSearchParams({ returnTo })}`;
    const review = reviewId && pathname === '/authority/review' && !hasQuery;
    const asset = !hasQuery && (pathname === '/favicon.svg' || pathname.startsWith('/assets/live-approval-'));
    if (login || review || asset) return browserAssets.handle(request) ?? unavailable(404);
  }
  if (hasQuery) return unavailable(404);

  if (method === 'GET') {
    if (ownerReviewPath.test(pathname)) return readReview(request);
    if (actorStepUpPath.test(pathname)) return readStepUp(request);
    if (actorReceiptPath.test(pathname)) return readReceipt(request);
  }
  if (method === 'POST') {
    if (ownerDecisionPath.test(pathname)) return decideReview(request);
    if (pathname === '/api/v2/delegated/bookings/prepare') return prepareBooking(request);
    if (pathname === '/api/v2/delegated/bookings') return commitBooking(request);
  }
  return unavailable(404);
};

const forbidden = () => ({ data: null, error: { code: 'PT403' } });

/**
 * Narrow the existing factories' trusted RPC capability. Their normal caller
 * verification precedes resource admission here. Core still checks live
 * authority, scheduling and exact retry inside the selected operation.
 */
export const createLocalApprovalDemoRpc = ({ getScope, rpc }) => async (name, args) => {
  const scope = getScope();
  if (!scope) return forbidden();
  const owner = scope.ownerPrincipalId && args.p_context?.principalId === scope.ownerPrincipalId;
  const actor = scope.actorId && args.p_context?.actorId === scope.actorId;
  const review = scope.reviewId && args.p_review_id === scope.reviewId;
  switch (name) {
    case 'project_s_get_step_up_review_v2':
    case 'project_s_approve_step_up_v2':
      if (!owner || !review) return forbidden();
      break;
    case 'project_s_revoke_step_up_v2':
      // Only decline of the reviewed pending revision is part of this demo.
      if (!owner || !review || scope.reviewRevision === undefined ||
          args.p_expected_revision !== scope.reviewRevision) return forbidden();
      break;
    case 'project_s_get_delegated_step_up_v2':
      if (!actor || !review) return forbidden();
      break;
    case 'project_s_read_delegated_booking_receipt_v2':
      if (!actor || !scope.receiptId || args.p_receipt_id !== scope.receiptId) return forbidden();
      break;
    case 'project_s_prepare_delegated_booking_v2':
    case 'project_s_commit_delegated_booking_v2':
      if (!actor) return forbidden();
      break;
    case 'project_s_get_actor_credential_v2':
      break;
    default:
      return forbidden();
  }
  return rpc(name, args);
};
