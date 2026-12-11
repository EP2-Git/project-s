import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { V2ActorRevokedData } from '@project-s/contracts/v2';
import ActorCredentialRevoke from '@/features/actor-credential-revoke/ActorCredentialRevoke';
import {
  ActorCredentialRevokeClientError,
  type ActorCredentialRevokeClient,
} from '@/services/actorCredentialRevokeClient';

const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherActorId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const target = { actorId, expectedRevision: 1 };
const acknowledgement: V2ActorRevokedData = {
  actorId, revision: 2, state: 'revoked', revokedAt: '2026-12-11T12:00:00.000000Z',
};
const fixture = () => ({ revoke: vi.fn<ActorCredentialRevokeClient['revoke']>().mockResolvedValue(acknowledgement) });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ready) => { resolve = ready; });
  return { promise, resolve };
};
const mount = (client = fixture()) => ({
  ...render(<ActorCredentialRevoke target={target} sessionKey="account-a" client={client} />), client,
});
const revokeButton = () => screen.getByRole('button', { name: 'Revoke this agent’s access', exact: true });

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('exact owner credential revocation', () => {
  it('explains the bounded effect without an automatic action or credential display', () => {
    const { client } = mount();
    expect(screen.getByRole('heading', { name: 'Manage agent access', exact: true })).toBeVisible();
    expect(screen.getByText(/stops future bookings and receipt access/)).toBeVisible();
    expect(screen.getByText(/Existing bookings will not be cancelled/)).toBeVisible();
    expect(revokeButton()).toBeEnabled();
    expect(client.revoke).not.toHaveBeenCalled();
    expect(screen.queryByText(actorId)).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('requires deliberate focused keyboard activation and sends the exact target/revision', async () => {
    const user = userEvent.setup();
    const { client } = mount();
    await user.keyboard('{Escape}{Enter}');
    expect(client.revoke).not.toHaveBeenCalled();
    revokeButton().focus();
    await user.keyboard(' ');
    expect(client.revoke).toHaveBeenCalledOnce();
    expect(client.revoke).toHaveBeenCalledWith(actorId, { expectedRevision: 1 }, expect.any(AbortSignal));
    const result = await screen.findByRole('heading', { name: 'Agent access revoked', exact: true });
    expect(result).toBeVisible();
    expect(result).toHaveFocus();
    expect(screen.getByText(/Existing bookings have not been cancelled/)).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('waits for durable acknowledgement and locks duplicate clicks immediately', async () => {
    const pending = deferred<V2ActorRevokedData>();
    const { client } = mount();
    client.revoke.mockReturnValueOnce(pending.promise);
    const button = revokeButton();
    act(() => { fireEvent.click(button); fireEvent.click(button); });
    expect(client.revoke).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Revoking access…', exact: true })).toBeDisabled();
    expect(screen.queryByRole('heading', { name: 'Agent access revoked', exact: true })).toBeNull();
    await act(async () => pending.resolve(acknowledgement));
    expect(screen.getByRole('heading', { name: 'Agent access revoked', exact: true })).toBeVisible();
  });

  it('retains only the exact selected input after an uncertain response and explicitly retries it', async () => {
    const { client } = mount();
    client.revoke.mockRejectedValueOnce(new ActorCredentialRevokeClientError('uncertain'));
    fireEvent.click(revokeButton());
    const uncertain = await screen.findByRole('heading', { name: 'Revocation result unavailable', exact: true });
    expect(uncertain).toHaveFocus();
    expect(screen.queryByRole('heading', { name: 'Agent access revoked', exact: true })).toBeNull();
    expect(client.revoke).toHaveBeenCalledOnce();
    const first = client.revoke.mock.calls[0];
    expect(Object.isFrozen(first[1])).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Retry revocation', exact: true }));
    expect(await screen.findByRole('heading', { name: 'Agent access revoked', exact: true })).toBeVisible();
    expect(client.revoke).toHaveBeenCalledTimes(2);
    expect(client.revoke.mock.calls[1].slice(0, 2)).toEqual(first.slice(0, 2));
    expect(client.revoke.mock.calls[1][1]).toBe(first[1]);
  });

  it('does not reflect unknown upstream diagnostics or assume a failed transport means no revocation', async () => {
    const { client } = mount();
    client.revoke.mockRejectedValueOnce(new Error('synthetic-private-diagnostic-do-not-display'));
    fireEvent.click(revokeButton());
    expect(await screen.findByRole('heading', { name: 'Revocation result unavailable', exact: true })).toBeVisible();
    expect(screen.getByText(/may already be recorded/)).toBeVisible();
    expect(screen.queryByText(/synthetic-private-diagnostic/)).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Agent access revoked', exact: true })).toBeNull();
    expect(client.revoke).toHaveBeenCalledOnce();
  });

  for (const result of [
    { ...acknowledgement, actorId: otherActorId },
    { ...acknowledgement, revision: 3 },
  ]) {
    it(`keeps a mismatched ${result.actorId === actorId ? 'revision' : 'actor'} result uncertain`, async () => {
      const { client } = mount();
      client.revoke.mockResolvedValueOnce(result);
      fireEvent.click(revokeButton());
      expect(await screen.findByRole('heading', { name: 'Revocation result unavailable', exact: true })).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'Agent access revoked', exact: true })).toBeNull();
      expect(screen.getByRole('button', { name: 'Retry revocation', exact: true })).toBeEnabled();
      expect(client.revoke).toHaveBeenCalledOnce();
    });
  }

  it('re-arms an early busy timer and still requires an explicit identical retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const started = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(started);
    const { client, unmount } = mount();
    try {
      client.revoke.mockRejectedValueOnce(new ActorCredentialRevokeClientError('busy', 1));
      await act(async () => { fireEvent.click(revokeButton()); });
      const retry = screen.getByRole('button', { name: 'Retry revocation', exact: true });
      expect(retry).toBeDisabled();
      clock.mockReturnValue(started + 999);
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(retry).toBeDisabled();
      expect(client.revoke).toHaveBeenCalledOnce();
      clock.mockReturnValue(started + 1_000);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(retry).toBeEnabled();
      expect(client.revoke).toHaveBeenCalledOnce();
      await act(async () => { fireEvent.click(retry); });
      expect(client.revoke).toHaveBeenCalledTimes(2);
      expect(client.revoke.mock.calls[1].slice(0, 2)).toEqual(client.revoke.mock.calls[0].slice(0, 2));
      expect(screen.getByRole('heading', { name: 'Agent access revoked', exact: true })).toBeVisible();
    } finally {
      unmount();
      clock.mockRestore();
      vi.useRealTimers();
    }
  });

  for (const kind of ['authentication', 'unavailable'] as const) {
    it(`removes actions without inventing revocation after ${kind}`, async () => {
      const { client } = mount();
      client.revoke.mockRejectedValueOnce(new ActorCredentialRevokeClientError(kind));
      fireEvent.click(revokeButton());
      const heading = kind === 'authentication' ? 'Sign in to manage agent access' : 'Agent access control unavailable';
      expect(await screen.findByRole('heading', { name: heading, exact: true })).toBeVisible();
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Agent access revoked', exact: true })).toBeNull();
      expect(client.revoke).toHaveBeenCalledOnce();
    });
  }

  it('shows no action or selected-agent details while signed out', () => {
    const client = fixture();
    render(<ActorCredentialRevoke target={target} sessionKey={null} client={client} />);
    expect(screen.getByText('Sign in to manage agent access.')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/stops future bookings/)).toBeNull();
    expect(client.revoke).not.toHaveBeenCalled();
  });

  for (const invalid of [null, { actorId: 'not-an-actor', expectedRevision: 1 },
    { actorId, expectedRevision: 0 }, { actorId, expectedRevision: 1.5 }]) {
    it(`does not offer a control for ${invalid === null ? 'missing' : 'invalid'} target ${JSON.stringify(invalid)}`, () => {
      const client = fixture();
      render(<ActorCredentialRevoke target={invalid} sessionKey="account-a" client={client} />);
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.queryByText(/stops future bookings/)).toBeNull();
      expect(client.revoke).not.toHaveBeenCalled();
    });
  }

  it('does not offer a control without an account-bound client', () => {
    render(<ActorCredentialRevoke target={target} sessionKey="account-a" client={null} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Agent access controls are unavailable here.')).toBeVisible();
  });

  it('normalizes the actor reference without changing the exact revision', async () => {
    const client = fixture();
    render(<ActorCredentialRevoke target={{ ...target, actorId: actorId.toUpperCase() }} sessionKey="account-a" client={client} />);
    fireEvent.click(revokeButton());
    expect(client.revoke).toHaveBeenCalledWith(actorId, { expectedRevision: 1 }, expect.any(AbortSignal));
    expect(await screen.findByRole('heading', { name: 'Agent access revoked', exact: true })).toBeVisible();
  });

  it('aborts and ignores an old account action when sign-out removes the account context', async () => {
    const pending = deferred<V2ActorRevokedData>();
    const { client, rerender } = mount();
    client.revoke.mockReturnValueOnce(pending.promise);
    fireEvent.click(revokeButton());
    const signal = client.revoke.mock.calls[0][2]!;
    rerender(<ActorCredentialRevoke target={target} sessionKey={null} client={client} />);
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole('button')).toBeNull();
    await act(async () => pending.resolve(acknowledgement));
    expect(screen.queryByRole('heading', { name: 'Agent access revoked', exact: true })).toBeNull();
  });

  it('clears uncertain action state synchronously on account switch and ignores late completion', async () => {
    const pending = deferred<V2ActorRevokedData>();
    const { client, rerender } = mount();
    client.revoke.mockReturnValueOnce(pending.promise);
    fireEvent.click(revokeButton());
    const signal = client.revoke.mock.calls[0][2]!;
    rerender(<ActorCredentialRevoke target={target} sessionKey="account-b" client={client} />);
    expect(signal.aborted).toBe(true);
    expect(revokeButton()).toBeEnabled();
    await act(async () => pending.resolve(acknowledgement));
    expect(screen.queryByRole('heading', { name: 'Agent access revoked', exact: true })).toBeNull();
    expect(client.revoke).toHaveBeenCalledOnce();
  });

  it('does not carry an acknowledgement to a different target, revision or client', async () => {
    const client = fixture();
    const { rerender } = mount(client);
    fireEvent.click(revokeButton());
    await screen.findByRole('heading', { name: 'Agent access revoked', exact: true });
    rerender(<ActorCredentialRevoke target={{ ...target, actorId: otherActorId }} sessionKey="account-a" client={client} />);
    expect(screen.queryByRole('heading', { name: 'Agent access revoked', exact: true })).toBeNull();
    fireEvent.click(revokeButton());
    await screen.findByRole('heading', { name: 'Revocation result unavailable', exact: true });
    rerender(<ActorCredentialRevoke target={{ actorId: otherActorId, expectedRevision: 2 }} sessionKey="account-a" client={client} />);
    expect(screen.queryByRole('heading', { name: 'Revocation result unavailable', exact: true })).toBeNull();
    const replacement = fixture();
    rerender(<ActorCredentialRevoke target={{ actorId: otherActorId, expectedRevision: 2 }} sessionKey="account-a" client={replacement} />);
    expect(revokeButton()).toBeEnabled();
    expect(replacement.revoke).not.toHaveBeenCalled();
  });

  it('preserves an uncertain attempt when a parent recreates the same target value', async () => {
    const { client, rerender } = mount();
    client.revoke.mockRejectedValueOnce(new ActorCredentialRevokeClientError('uncertain'));
    fireEvent.click(revokeButton());
    await screen.findByRole('heading', { name: 'Revocation result unavailable', exact: true });
    rerender(<ActorCredentialRevoke target={{ ...target }} sessionKey="account-a" client={client} />);
    expect(screen.getByRole('button', { name: 'Retry revocation', exact: true })).toBeEnabled();
    expect(client.revoke).toHaveBeenCalledOnce();
  });

  it('aborts an old client operation and ignores its result after a client replacement', async () => {
    const pending = deferred<V2ActorRevokedData>();
    const { client, rerender } = mount();
    client.revoke.mockReturnValueOnce(pending.promise);
    fireEvent.click(revokeButton());
    const signal = client.revoke.mock.calls[0][2]!;
    const replacement = fixture();
    rerender(<ActorCredentialRevoke target={target} sessionKey="account-a" client={replacement} />);
    expect(signal.aborted).toBe(true);
    expect(revokeButton()).toBeEnabled();
    await act(async () => pending.resolve(acknowledgement));
    expect(screen.queryByRole('heading', { name: 'Agent access revoked', exact: true })).toBeNull();
    expect(replacement.revoke).not.toHaveBeenCalled();
  });

  it('removes a previous acknowledgement when the account context changes', async () => {
    const { client, rerender } = mount();
    fireEvent.click(revokeButton());
    await screen.findByRole('heading', { name: 'Agent access revoked', exact: true });
    rerender(<ActorCredentialRevoke target={target} sessionKey="account-b" client={client} />);
    expect(screen.queryByRole('heading', { name: 'Agent access revoked', exact: true })).toBeNull();
    expect(revokeButton()).toBeEnabled();
    expect(client.revoke).toHaveBeenCalledOnce();
  });

  it('aborts an in-flight operation on unmount and ignores its later result', async () => {
    const pending = deferred<V2ActorRevokedData>();
    const { client, unmount } = mount();
    client.revoke.mockReturnValueOnce(pending.promise);
    fireEvent.click(revokeButton());
    const signal = client.revoke.mock.calls[0][2]!;
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(acknowledgement));
    expect(screen.queryByRole('heading', { name: 'Agent access revoked', exact: true })).toBeNull();
  });
});
