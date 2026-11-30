import { describe, it, expect } from 'vitest';
import { encrypt, decrypt } from '../src/worker/crypto';
import { billingCycle } from '../src/worker/refresh';
import worker from '../src/worker/index';

describe('security and billing', () => {
  it('encrypts and detects tampering', async () => {
    const key = btoa('x'.repeat(32));
    const value = await encrypt(key, {secret:'example-secret'});
    expect(await decrypt(key, value.encrypted_payload, value.iv)).toEqual({secret:'example-secret'});
    const bytes = Uint8Array.from(atob(value.encrypted_payload), c => c.charCodeAt(0)); bytes[0] ^= 1;
    await expect(decrypt(key, btoa(String.fromCharCode(...bytes)), value.iv)).rejects.toThrow();
  });
  it('clamps month-end billing dates', () => {
    const cycle = billingCycle(31, new Date('2025-02-28T12:00:00Z'));
    expect(cycle.start.toISOString()).toBe('2025-02-28T00:00:00.000Z');
    expect(cycle.next.toISOString()).toBe('2025-03-31T00:00:00.000Z');
  });
  it('requires authentication for dashboard', async () => {
    const response = await worker.fetch(new Request('https://example.com/api/dashboard'), {} as never, {} as never);
    expect(response.status).toBe(401);
  });
});
