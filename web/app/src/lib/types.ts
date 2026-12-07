export type SnapshotSource = 'mac' | 'cloud';
export type SnapshotStatus = 'ok' | 'error' | 'stale';

export interface Snapshot {
  provider_id: string;
  display_name: string;
  source: SnapshotSource;
  status: SnapshotStatus;
  primary_label: string | null;
  remaining_usd: number | null;
  limit_usd: number | null;
  remaining_percent: number | null;
  reset_at: string | null;
  details_json: string | null;
  updated_at: string;
  last_success_at?: string | null;
  last_attempt_at?: string | null;
  measurement_kind?: 'balance' | 'configured' | 'budget_headroom' | 'credits' | 'quota' | 'unknown';
  currency?: string | null;
}

export interface DashboardSummary {
  total_remaining_usd: number;
  active_providers: number;
  verified_usd_accounts?: number;
  last_mac_sync_at: string | null;
  last_cloud_refresh_at: string | null;
}

export interface DashboardResponse {
  /** The signed-in app user, when the server included it alongside the rows. */
  user?: string;
  snapshots: Snapshot[];
  summary: DashboardSummary;
}

export interface MeResponse {
  github_login?: string;
  error?: string;
}

export type VaultKind = 'api_key' | 'openai_budget' | 'custom_endpoint';

export type WriteMode = 'create' | 'update';

export interface RefreshOutcome {
  ok: boolean;
  updated: number;
  skipped: number;
  providerFailures: number;
  writeFailures: number;
  error?: string;
}

export interface VaultEntry {
  id: string;
  provider_id: string;
  label: string;
  kind: VaultKind;
  updated_at: string;
  configured: boolean;
  decrypt_error?: boolean;
  monthlyBudget?: number;
  currency?: string;
  monthlyBudgetUSD?: number;
  resetDayOfMonth?: number;
  /** Exa management key id, paired with its service key. */
  apiKeyId?: string;
  /** OpenAI organization id, shared by accounts of one organization. */
  organizationId?: string;
  /** Higgsfield configured credit balance when no live figure exists. */
  creditBalance?: number;
  /** A manually reported plan carrying no credential (Higgsfield Plan). */
  manual?: true;
  /** User-entered renewal date for a manual plan, ISO 8601 when set. */
  renewalAt?: string;
  url?: string;
  authHeader?: string;
  authPrefix?: string;
  remainingPath?: string;
  limitPath?: string;
  resetAtPath?: string;
}

export interface VaultConfig {
  secret?: string;
  adminApiKey?: string;
  monthlyBudgetUSD?: number;
  monthlyBudget?: number;
  resetDayOfMonth?: number;
  apiKeyId?: string;
  organizationId?: string;
  creditBalance?: number;
  manual?: boolean;
  /** User-entered renewal date for a manual plan, ISO 8601. */
  renewalAt?: string;
  currency?: string;
  url?: string;
  authHeader?: string;
  authPrefix?: string;
  remainingPath?: string;
  limitPath?: string;
  resetAtPath?: string;
}

export interface VaultWrite {
  provider_id: string;
  label: string;
  kind: VaultKind;
  config: VaultConfig;
}

export interface DeviceToken {
  id: string;
  name: string;
  last_seen_at: string | null;
  created_at: string;
}

export interface CreatedDeviceToken extends DeviceToken {
  token: string;
}

export type Theme = 'dark' | 'light';
