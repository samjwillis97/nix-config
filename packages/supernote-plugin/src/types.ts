/**
 * Wire types for the bridge review and request API, plus the local plugin
 * configuration. These mirror packages/supernote-bridge/internal/api.
 */

export type ReviewStatus =
  | 'pending'
  | 'approved'
  | 'changes_requested'
  | 'superseded';

export type ReviewDecision = 'approved' | 'changes_requested';

export interface Review {
  id: string;
  title: string;
  file_path: string;
  file_id: string;
  version: number;
  origin: string;
  notes: string;
  status: ReviewStatus;
  decision_note?: string;
  supersedes?: string;
  superseded_by?: string;
  created_at: string;
  updated_at: string;
  decided_at?: string;
}

export type RequestStatus = 'open' | 'claimed' | 'done' | 'failed';
export type RequestScope = 'page' | 'notebook';

export interface AgentRequest {
  id: string;
  device_path: string;
  opc_path: string;
  file_id: string;
  scope: RequestScope;
  page: number;
  instruction: string;
  status: RequestStatus;
  claimed_by?: string;
  claimed_at?: string;
  result?: string;
  failure_reason?: string;
  created_at: string;
  updated_at: string;
  closed_at?: string;
}

export interface NewRequest {
  devicePath: string;
  scope: RequestScope;
  page?: number;
  instruction?: string;
}

export interface PluginConfig {
  baseUrl: string;
  token: string;
}
