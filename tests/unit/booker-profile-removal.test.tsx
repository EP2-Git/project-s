import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { V2BookerProfileDeletedData } from '@project-s/contracts/v2';
import BookerProfileRemoval from '@/features/booker-profile-removal/BookerProfileRemoval';
import {
  ReviewedBookerProfileDeleteClientError,
  type ReviewedBookerProfileDeleteClient,
} from '@/services/reviewedBookerProfileDeleteClient';

const profileId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const target = { profileId, expectedRevision: 3 };
const acknowledgement: V2BookerProfileDeletedData = {
  profileId, state: 'deleted', deletedAt: '2026-12-15T12:00:00.000000Z',
};
const fixture = () => ({ remove: vi.fn<ReviewedBookerProfileDeleteClient['remove']>().mockResolvedValue(acknowledgement) });
const mount = (client = fixture()) => ({
  ...render(<BookerProfileRemoval target={target} sessionKey="account-a" client={client} />), client,
});
const removeButton = () => screen.getByRole('button', { name: 'Remove these booking details', exact: true });

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('explicit owner removal of saved booking details', () => {
  it('explains profile removal and dependent authority without changing booking status or acting automatically', async () => {
    const user = userEvent.setup();
    const { client } = mount();
    expect(screen.getByRole('heading', { name: 'Manage booking details', exact: true })).toBeVisible();
    expect(screen.getByText(/name, email and time zone/)).toBeVisible();
    expect(screen.getByText(/Unused permissions and approvals relying on them stop working/)).toBeVisible();
    expect(screen.getByText(/Existing bookings keep their current status/)).toBeVisible();
    expect(screen.queryByText(profileId)).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    await user.keyboard('{Escape}{Enter}');
    expect(client.remove).not.toHaveBeenCalled();
    removeButton().focus();
    await user.keyboard(' ');
    expect(client.remove).toHaveBeenCalledOnce();
    expect(client.remove).toHaveBeenCalledWith(profileId, { expectedRevision: 3 }, expect.any(AbortSignal));
    const outcome = await screen.findByRole('heading', { name: 'Booking details removed', exact: true });
    expect(outcome).toHaveFocus();
    expect(screen.getByText(/saved name, email and time zone have been removed/)).toBeVisible();
    expect(screen.getByText(/Existing bookings keep their current status/)).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('retries the identical frozen removal after busy and uncertain results, only on another explicit action', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const started = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(started);
    const { client, unmount } = mount();
    try {
      client.remove.mockRejectedValueOnce(new ReviewedBookerProfileDeleteClientError('busy', 1));
      client.remove.mockRejectedValueOnce(new Error('synthetic-private-profile-diagnostic'));
      await act(async () => { fireEvent.click(removeButton()); });
      expect(screen.getByRole('heading', { name: 'Removal result unavailable', exact: true })).toHaveFocus();
      expect(screen.getByText(/service is busy/)).toBeVisible();
      const retry = screen.getByRole('button', { name: 'Retry removal', exact: true });
      expect(retry).toBeDisabled();
      expect(client.remove).toHaveBeenCalledOnce();
      clock.mockReturnValue(started + 1_000);
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(retry).toBeEnabled();
      expect(client.remove).toHaveBeenCalledOnce();
      await act(async () => { fireEvent.click(retry); });
      expect(screen.getByText(/removal may already be recorded/)).toBeVisible();
      expect(screen.queryByText(/synthetic-private-profile/)).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Booking details removed', exact: true })).toBeNull();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry removal', exact: true })); });
      expect(screen.getByRole('heading', { name: 'Booking details removed', exact: true })).toBeVisible();
      const first = client.remove.mock.calls[0];
      expect(Object.isFrozen(first[1])).toBe(true);
      expect(client.remove).toHaveBeenCalledTimes(3);
      for (const call of client.remove.mock.calls) {
        expect(call[0]).toBe(profileId);
        expect(call[1]).toBe(first[1]);
      }
    } finally {
      unmount();
    }
  });

  for (const result of [
    { ...acknowledgement, profileId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
    { ...acknowledgement, state: 'active' },
    { ...acknowledgement, deletedAt: 'not-an-instant' },
  ]) {
    it(`keeps a mismatched or invalid acknowledgement uncertain: ${JSON.stringify(result)}`, async () => {
      const { client } = mount();
      client.remove.mockResolvedValueOnce(result as V2BookerProfileDeletedData);
      fireEvent.click(removeButton());
      expect(await screen.findByRole('heading', { name: 'Removal result unavailable', exact: true })).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'Booking details removed', exact: true })).toBeNull();
      expect(screen.getByRole('button', { name: 'Retry removal', exact: true })).toBeEnabled();
    });
  }

  for (const kind of ['authentication', 'unavailable'] as const) {
    it(`requires refreshed context rather than retry after ${kind}`, async () => {
      const { client } = mount();
      client.remove.mockRejectedValueOnce(new ReviewedBookerProfileDeleteClientError(kind));
      fireEvent.click(removeButton());
      const heading = kind === 'authentication' ? 'Sign in to manage booking details' : 'Booking details control unavailable';
      expect(await screen.findByRole('heading', { name: heading, exact: true })).toHaveFocus();
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Booking details removed', exact: true })).toBeNull();
      expect(client.remove).toHaveBeenCalledOnce();
    });
  }

  it('exposes no action for missing account, client or valid selected profile revision', () => {
    const client = fixture();
    const { rerender } = render(<BookerProfileRemoval target={target} sessionKey={null} client={client} />);
    expect(screen.getByText('Sign in to manage booking details.')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
    for (const invalid of [null, { ...target, profileId: 'invalid' }, { ...target, expectedRevision: 0 }, { ...target, expectedRevision: 1.5 }]) {
      rerender(<BookerProfileRemoval target={invalid} sessionKey="account-a" client={client} />);
      expect(screen.getByText('Booking details controls are unavailable here.')).toBeVisible();
      expect(screen.queryByRole('button')).toBeNull();
    }
    rerender(<BookerProfileRemoval target={target} sessionKey="account-a" client={null} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(client.remove).not.toHaveBeenCalled();
  });

  it('does not carry the result of an old selected profile into its replacement', async () => {
    let resolve!: (result: V2BookerProfileDeletedData) => void;
    const pending = new Promise<V2BookerProfileDeletedData>((ready) => { resolve = ready; });
    const { client, rerender } = mount();
    client.remove.mockReturnValueOnce(pending);
    fireEvent.click(removeButton());
    const signal = client.remove.mock.calls[0][2]!;
    rerender(<BookerProfileRemoval target={{ profileId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', expectedRevision: 1 }} sessionKey="account-a" client={client} />);
    expect(signal.aborted).toBe(true);
    expect(removeButton()).toBeEnabled();
    await act(async () => resolve(acknowledgement));
    expect(screen.queryByRole('heading', { name: 'Booking details removed', exact: true })).toBeNull();
    expect(client.remove).toHaveBeenCalledOnce();
  });
});
