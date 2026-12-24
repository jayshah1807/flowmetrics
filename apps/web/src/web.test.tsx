import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LevelBadge, ScoreRing } from './components/brand';
import { Confirm, ToastProvider, useToast } from './components/ui';
import { fmtDays, fmtPct, levelOf, timeAgo } from './lib/format';
import { ApiError, api, setAccessToken } from './lib/api';

describe('format helpers', () => {
  it('handles missing values without crashing', () => {
    expect(fmtPct(null)).toBe('–');
    expect(fmtDays(undefined)).toBe('–');
    expect(timeAgo(null)).toMatch(/never/i);
  });
  it('maps scores to health levels at the thresholds', () => {
    expect(levelOf(80)).toBe('healthy');
    expect(levelOf(79)).toBe('watch');
    expect(levelOf(10)).toBe('at_risk');
  });
});

describe('brand components', () => {
  it('ScoreRing is accessible to screen readers', () => {
    render(<ScoreRing score={72} label="Health" />);
    expect(screen.getByRole('img')).toHaveAccessibleName(/Health 72 out of 100/);
  });
  it('LevelBadge shows the level', () => {
    render(<LevelBadge score={90} />);
    expect(screen.getByText(/healthy/i)).toBeInTheDocument();
  });
});

describe('ui', () => {
  it('Confirm calls back only on confirm', () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(<Confirm open title="Delete?" confirmLabel="Delete" onConfirm={onConfirm} onClose={onClose}>Sure?</Confirm>);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
  it('toasts appear', async () => {
    function Fire() {
      const toast = useToast();
      return <button onClick={() => toast('success', 'Saved!')}>go</button>;
    }
    render(<ToastProvider><Fire /></ToastProvider>);
    fireEvent.click(screen.getByText('go'));
    await waitFor(() => expect(screen.getByText('Saved!')).toBeInTheDocument());
  });
});

describe('api client', () => {
  it('sends the bearer token and CSRF header, and turns errors into ApiError', async () => {
    setAccessToken('abc');
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Nope', code: 'forbidden' } }), { status: 403, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const err = await api('/orgs/x/members').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(403);
    const headers = new Headers(fetchMock.mock.calls[0][1].headers);
    expect(headers.get('Authorization')).toBe('Bearer abc');
    expect(headers.get('X-Requested-With')).toBe('flowmetric');
    vi.unstubAllGlobals();
  });
});
