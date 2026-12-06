import {
  activeReviews,
  currentScopeLabel,
  formatAge,
  oneLine,
  recentRequests,
  requestStatusLabel,
  reviewStatusLabel,
  scopeLabel,
} from '../src/format';
import type {AgentRequest, Review} from '../src/types';

const now = Date.parse('2026-12-06T12:00:00Z');

function review(
  id: string,
  status: Review['status'],
  createdAt: string,
): Review {
  return {
    id,
    title: id,
    file_path: `/INBOX/${id}.epub`,
    file_id: id,
    version: 1,
    origin: 'agent',
    notes: '',
    status,
    created_at: createdAt,
    updated_at: createdAt,
  };
}

function request(
  id: string,
  status: AgentRequest['status'],
  createdAt: string,
  scope: AgentRequest['scope'],
  opcPath: string,
): AgentRequest {
  return {
    id,
    device_path: `/storage/emulated/0/INBOX/${id}.epub`,
    opc_path: opcPath,
    file_id: id,
    scope,
    page: scope === 'page' ? 4 : 0,
    instruction: '',
    status,
    created_at: createdAt,
    updated_at: createdAt,
  };
}

describe('formatAge', () => {
  it.each([
    ['2026-12-06T11:59:40Z', 'just now'],
    ['2026-12-06T11:55:00Z', '5 min ago'],
    ['2026-12-06T10:00:00Z', '2 h ago'],
    ['2026-12-03T12:00:00Z', '3 d ago'],
    ['2026-10-06T12:00:00Z', '2 mo ago'],
    ['2024-12-06T12:00:00Z', '2 y ago'],
  ])('formats %s as %s', (value, expected) => {
    expect(formatAge(value, now)).toBe(expected);
  });

  it('handles an invalid time and a future time', () => {
    expect(formatAge('not a date', now)).toBe('unknown time');
    expect(formatAge('2026-12-06T12:05:00Z', now)).toBe('just now');
  });
});

describe('review and request lists', () => {
  it('keeps only active reviews, newest first', () => {
    const reviews = [
      review('old-pending', 'pending', '2026-12-01T12:00:00Z'),
      review('approved', 'approved', '2026-12-05T12:00:00Z'),
      review('new-changes', 'changes_requested', '2026-12-06T10:00:00Z'),
      review('superseded', 'superseded', '2026-12-04T12:00:00Z'),
    ];
    expect(activeReviews(reviews).map(item => item.id)).toEqual([
      'new-changes',
      'old-pending',
    ]);
  });

  it('sorts recent requests newest first and applies the limit', () => {
    const requests = [
      request(
        'older',
        'open',
        '2026-12-01T12:00:00Z',
        'page',
        '/NOTE/Note/x.note',
      ),
      request(
        'newer',
        'done',
        '2026-12-06T11:00:00Z',
        'page',
        '/NOTE/Note/x.note',
      ),
      request(
        'middle',
        'claimed',
        '2026-12-03T12:00:00Z',
        'page',
        '/NOTE/Note/x.note',
      ),
    ];
    expect(recentRequests(requests, 2).map(item => item.id)).toEqual([
      'newer',
      'middle',
    ]);
  });
});

describe('labels', () => {
  it('labels review and request statuses', () => {
    expect(reviewStatusLabel('pending')).toBe('Pending review');
    expect(reviewStatusLabel('changes_requested')).toBe('Changes requested');
    expect(reviewStatusLabel('superseded')).toBe('Superseded');
    expect(requestStatusLabel('open')).toBe('Open');
    expect(requestStatusLabel('failed')).toBe('Failed');
  });

  it('labels page and whole-file requests', () => {
    expect(
      scopeLabel(
        request(
          'p',
          'open',
          '2026-12-06T12:00:00Z',
          'page',
          '/NOTE/Note/x.note',
        ),
      ),
    ).toBe('Page 4');
    expect(
      scopeLabel(
        request(
          'n',
          'open',
          '2026-12-06T12:00:00Z',
          'notebook',
          '/NOTE/Note/x.note',
        ),
      ),
    ).toBe('Whole notebook');
    expect(
      scopeLabel(
        request(
          'd',
          'open',
          '2026-12-06T12:00:00Z',
          'notebook',
          '/DOCUMENT/Document/x.pdf',
        ),
      ),
    ).toBe('Whole document');
    expect(currentScopeLabel('/storage/emulated/0/Note/x.note')).toBe(
      'Whole notebook',
    );
    expect(currentScopeLabel('/storage/emulated/0/Document/x.pdf')).toBe(
      'Whole document',
    );
  });

  it('collapses whitespace and truncates one-line previews', () => {
    expect(oneLine('  hello\n\nworld  ')).toBe('hello world');
    expect(oneLine('abcdef', 4)).toBe('abc…');
    expect(oneLine(undefined)).toBe('');
  });
});
