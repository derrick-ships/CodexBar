import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderSecretDialog } from '../app/src/ui/components/secrets-dialog';
import { defaultSettingsState, renderSettings } from '../app/src/ui/components/settings';
import { connectMacFor, renderConnectMac } from '../app/src/ui/components/templates';

const workerUrl = 'https://usagebox.example';
const mac = { id: 'mac-1', name: 'Office Mac', created_at: '2026-04-01T12:00:00Z', last_seen_at: null };

afterEach(() => vi.useRealTimers());

describe('Mac pairing', () => {
  it('shows waiting when a newly issued code has never contacted UsageBox', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(mac.created_at));
    const view = renderSettings({ ...defaultSettingsState(), tokens: [mac] }).value;
    expect(view).toContain('Waiting for first sync');
    expect(view).not.toContain('Last seen');
    expect(view).not.toContain('Just now');
    expect(view).toContain('Check Mac connection');
  });

  it('shows the time of each Mac’s own last contact separately from its code creation', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-01T12:00:00Z'));
    const seen = '2026-05-01T11:55:00Z';
    const view = renderSettings({
      ...defaultSettingsState(), tokens: [mac, { ...mac, id: 'mac-2', name: 'Home Mac', last_seen_at: seen }],
    }).value;
    expect(view).toContain('Waiting for first sync');
    expect(view).toContain('Last seen <time datetime="' + seen + '"');
    expect(view).toContain('>5m ago</time>');
    expect(view).not.toMatch(/Last sync|Last successful/i);
  });

  it('provides both native field values and the exact settings destination from either entry point', () => {
    const token = 'pair-fixture';
    const ready = renderConnectMac({ ...connectMacFor('antigravity', workerUrl), token }).value;
    for (const view of [ready, renderSecretDialog(token, false, workerUrl).value]) {
      expect(view).toContain('CodexBar Settings → iCloud Sync → Cloudflare PWA');
      expect(view).toContain('Push usage to a Cloudflare dashboard');
      expect(view).toContain('Worker URL');
      expect(view).toContain('data-token="' + workerUrl + '"');
      expect(view).toContain('Device sync token');
      expect(view).toContain('data-token="' + token + '"');
      expect(view).toContain('Sync Now');
    }
    expect(ready).not.toContain('data-action="generate-mac-code"');
    const before = renderConnectMac(connectMacFor('antigravity', workerUrl)).value;
    expect(before).toContain('data-action="generate-mac-code"');
    expect(before).not.toContain('data-action="copy-mac-code"');
  });
});
