import type {AgentRequest, RequestStatus, Review, ReviewStatus} from './types';
import {fileNameForPath, isNotePath} from './paths';

export function parseTime(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** A compact age such as "just now", "12 min ago", "3 h ago" or "2 d ago". */
export function formatAge(
  value: string | undefined,
  now: number = Date.now(),
): string {
  const parsed = parseTime(value);
  if (parsed === null) {
    return 'unknown time';
  }
  const seconds = Math.max(0, Math.round((now - parsed) / 1000));
  if (seconds < 60) {
    return 'just now';
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours} h ago`;
  }
  const days = Math.round(hours / 24);
  if (days < 30) {
    return `${days} d ago`;
  }
  const months = Math.round(days / 30);
  if (months < 12) {
    return `${months} mo ago`;
  }
  return `${Math.round(months / 12)} y ago`;
}

export function reviewStatusLabel(status: ReviewStatus): string {
  switch (status) {
    case 'pending':
      return 'Pending review';
    case 'changes_requested':
      return 'Changes requested';
    case 'approved':
      return 'Approved';
    case 'superseded':
      return 'Superseded';
  }
}

export function requestStatusLabel(status: RequestStatus): string {
  switch (status) {
    case 'open':
      return 'Open';
    case 'claimed':
      return 'Claimed';
    case 'done':
      return 'Done';
    case 'failed':
      return 'Failed';
  }
}

/** Reviews the device still cares about: pending or awaiting a new version. */
export function activeReviews(reviews: Review[]): Review[] {
  return reviews
    .filter(
      review =>
        review.status === 'pending' || review.status === 'changes_requested',
    )
    .sort(
      (left, right) =>
        (parseTime(right.created_at) ?? 0) - (parseTime(left.created_at) ?? 0),
    );
}

/** Most recently created requests first. */
export function recentRequests(
  requests: AgentRequest[],
  limit = 20,
): AgentRequest[] {
  return [...requests]
    .sort(
      (left, right) =>
        (parseTime(right.created_at) ?? 0) - (parseTime(left.created_at) ?? 0),
    )
    .slice(0, limit);
}

export function scopeLabel(
  request: Pick<AgentRequest, 'scope' | 'page' | 'opc_path'>,
): string {
  if (request.scope === 'page') {
    return request.page > 0 ? `Page ${request.page}` : 'Page';
  }
  return isNotePath(request.opc_path) ? 'Whole notebook' : 'Whole document';
}

export function currentScopeLabel(devicePath: string): string {
  return isNotePath(devicePath) ? 'Whole notebook' : 'Whole document';
}

export function requestTitle(request: AgentRequest): string {
  const name = fileNameForPath(request.opc_path || request.device_path);
  return name || 'Untitled request';
}

export function oneLine(
  value: string | undefined,
  maximumLength = 120,
): string {
  const flattened = (value ?? '').replace(/\s+/g, ' ').trim();
  if (flattened.length <= maximumLength) {
    return flattened;
  }
  return `${flattened.slice(0, Math.max(0, maximumLength - 1))}…`;
}
