import React, {useCallback, useEffect, useState} from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {apiForConfig, isApiError} from '../api';
import {loadConfig} from '../configStore';
import {ConfigValidationError} from '../configModel';
import {asScreenFailure, ScreenFailure} from '../errors';
import {activeReviews, formatAge, oneLine, reviewStatusLabel} from '../format';
import {ensureInternetPermission} from '../permissions';
import {openReviewDocument} from '../sdk';
import {
  Button,
  EmptyState,
  ErrorBanner,
  Field,
  Notice,
  NoticeText,
  StatusBadge,
} from '../ui';
import {colors, spacing, typography} from '../theme';
import type {Review, ReviewDecision} from '../types';

export default function ReviewsScreen({
  onOpenConfig,
}: {
  onOpenConfig: () => void;
}): React.JSX.Element {
  const [reviews, setReviews] = useState<Review[]>([]);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<ScreenFailure | null>(null);
  const [notice, setNotice] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [decision, setDecision] = useState<{
    review: Review;
    decision: ReviewDecision;
  } | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailure(null);
    try {
      await ensureInternetPermission();
      const config = await loadConfig();
      if (config.token.trim() === '') {
        setReviews([]);
        setFailure({
          kind: 'config',
          message: 'No device token is saved. Open Settings and enter it.',
        });
        return;
      }
      const all = await apiForConfig(config).listReviews();
      setReviews(activeReviews(all));
    } catch (error) {
      const mapped = asScreenFailure(error);
      setFailure(mapped);
      if (mapped.kind === 'config' || mapped.kind === 'unauthorized') {
        setReviews([]);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleOpen = async (review: Review) => {
    setBusyId(review.id);
    setNotice(null);
    try {
      await openReviewDocument(review.file_path);
    } catch (error) {
      setNotice({kind: 'error', message: asScreenFailure(error).message});
    } finally {
      setBusyId(null);
    }
  };

  const beginDecision = (review: Review, value: ReviewDecision) => {
    if (review.status !== 'pending') {
      return;
    }
    setDecision({review, decision: value});
    setDecisionNote('');
    setDecisionError(null);
  };

  const closeDecision = () => {
    if (submitting) {
      return;
    }
    setDecision(null);
    setDecisionError(null);
  };

  const submitDecision = async () => {
    if (!decision) {
      return;
    }
    setSubmitting(true);
    setDecisionError(null);
    try {
      await ensureInternetPermission();
      const config = await loadConfig();
      if (config.token.trim() === '') {
        throw new ConfigValidationError(
          'No device token is saved. Open Settings and enter it.',
        );
      }
      await apiForConfig(config).decideReview(
        decision.review.id,
        decision.decision,
        decisionNote,
      );
      setReviews(previous =>
        previous.filter(review => review.id !== decision.review.id),
      );
      setNotice({
        kind: 'success',
        message:
          decision.decision === 'approved'
            ? `Approved "${decision.review.title}" version ${decision.review.version}. Approval is final.`
            : `Requested changes to "${decision.review.title}" version ${decision.review.version}.`,
      });
      setDecision(null);
    } catch (error) {
      if (isApiError(error) && error.status === 409) {
        setDecision(null);
        setNotice({
          kind: 'error',
          message: 'That review is no longer pending. Refreshing the list.',
        });
        load();
      } else {
        const mapped = asScreenFailure(error);
        if (mapped.kind === 'config' || mapped.kind === 'unauthorized') {
          setDecision(null);
          setFailure(mapped);
        } else {
          setDecisionError(mapped.message);
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const errorAction =
    failure?.kind === 'config' || failure?.kind === 'unauthorized'
      ? {label: 'Open settings', onPress: onOpenConfig}
      : failure
        ? {
            label: 'Retry',
            onPress: () => {
              load();
            },
          }
        : undefined;

  return (
    <View style={styles.flex}>
      <FlatList
        data={reviews}
        keyExtractor={item => item.id}
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          <View>
            <Notice title="Feedback rule">
              <NoticeText>
                Feedback for an agent must be written as a highlight inside the
                document. Margin writing is not visible to agents.
              </NoticeText>
            </Notice>

            {failure ? (
              <ErrorBanner
                message={failure.message}
                actionLabel={errorAction?.label}
                onAction={errorAction?.onPress}
              />
            ) : null}

            {notice ? (
              notice.kind === 'error' ? (
                <ErrorBanner message={notice.message} />
              ) : (
                <Notice tone="success">
                  <NoticeText>{notice.message}</NoticeText>
                </Notice>
              )
            ) : null}

            <View style={styles.toolbar}>
              <Text style={styles.count}>
                {reviews.length} review{reviews.length === 1 ? '' : 's'}
              </Text>
              <Button
                compact
                label={loading ? 'Loading...' : 'Refresh'}
                onPress={() => {
                  load();
                }}
                disabled={loading}
              />
            </View>

            {loading ? (
              <Text style={styles.loading}>Loading reviews...</Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          !loading && !failure ? (
            <EmptyState
              title="No reviews waiting"
              body="Pending and changes-requested reviews will appear here. Use Refresh after an agent creates a review."
            />
          ) : null
        }
        renderItem={({item}) => (
          <ReviewCard
            review={item}
            busy={busyId === item.id}
            onOpen={() => {
              handleOpen(item);
            }}
            onDecision={value => beginDecision(item, value)}
          />
        )}
      />

      <Modal
        animationType="none"
        transparent
        visible={decision !== null}
        onRequestClose={closeDecision}>
        <View style={styles.overlay}>
          <View style={styles.modal}>
            <ScrollView
              contentContainerStyle={styles.modalContent}
              keyboardShouldPersistTaps="handled">
              <Text accessibilityRole="header" style={styles.modalTitle}>
                {decision?.decision === 'approved'
                  ? 'Approve this version?'
                  : 'Request changes?'}
              </Text>
              {decision ? (
                <Text style={styles.modalSubtitle}>
                  {decision.review.title} · version {decision.review.version}
                </Text>
              ) : null}

              {decision?.decision === 'approved' ? (
                <Notice title="Approval is final">
                  <NoticeText>
                    Once approved, this review cannot be changed from the
                    device, even when the document has annotations.
                  </NoticeText>
                </Notice>
              ) : (
                <Notice title="Feedback rule">
                  <NoticeText>
                    Write feedback for the agent on a highlight inside the
                    document before requesting changes. Margin writing is not
                    visible to agents.
                  </NoticeText>
                </Notice>
              )}

              <Field
                label="Note to the agent (optional)"
                value={decisionNote}
                onChangeText={setDecisionNote}
                placeholder="Add a short note for this decision"
                multiline
                maxLength={2000}
                helper="Up to 2,000 characters. The note is sent with the decision."
              />

              {decisionError ? <ErrorBanner message={decisionError} /> : null}

              <View style={styles.modalActions}>
                <Button
                  label="Cancel"
                  onPress={closeDecision}
                  disabled={submitting}
                  style={styles.flexButton}
                />
                <Button
                  label={
                    submitting
                      ? 'Sending...'
                      : decision?.decision === 'approved'
                        ? 'Approve final'
                        : 'Request changes'
                  }
                  variant="primary"
                  onPress={() => {
                    submitDecision();
                  }}
                  disabled={submitting}
                  style={styles.flexButton}
                />
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function ReviewCard({
  review,
  busy,
  onOpen,
  onDecision,
}: {
  review: Review;
  busy: boolean;
  onOpen: () => void;
  onDecision: (decision: ReviewDecision) => void;
}): React.JSX.Element {
  const pending = review.status === 'pending';
  return (
    <View style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${review.title}, version ${review.version}`}
        onPress={onOpen}
        style={({pressed}) => [styles.openArea, pressed && styles.pressed]}>
        <Text style={styles.cardTitle}>{review.title}</Text>
        <View style={styles.metaRow}>
          <StatusBadge
            label={reviewStatusLabel(review.status)}
            filled={pending}
          />
          <Text style={styles.meta}>
            Version {review.version} · {formatAge(review.created_at)}
          </Text>
        </View>
        {review.origin ? (
          <Text style={styles.origin}>From {review.origin}</Text>
        ) : null}
        {review.notes ? (
          <Text style={styles.notes}>{oneLine(review.notes, 240)}</Text>
        ) : null}
        <Text style={styles.openLink}>
          {busy ? 'Opening document...' : 'Open document'}
        </Text>
      </Pressable>

      <View style={styles.cardActions}>
        <Button
          label="Approve"
          onPress={() => onDecision('approved')}
          disabled={!pending || busy}
          style={styles.flexButton}
        />
        <Button
          label="Request changes"
          onPress={() => onDecision('changes_requested')}
          disabled={!pending || busy}
          style={styles.flexButton}
        />
      </View>
      {!pending ? (
        <Text style={styles.waiting}>
          Changes were requested. Waiting for the agent to send a new version.
          You can still open the document.
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  content: {
    padding: spacing.md,
    paddingBottom: spacing.xl,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
    gap: spacing.sm,
  },
  count: {
    ...typography.heading,
    flex: 1,
  },
  loading: {
    ...typography.body,
    color: colors.muted,
    marginBottom: spacing.md,
  },
  card: {
    borderWidth: 2,
    borderColor: colors.border,
    marginBottom: spacing.md,
    backgroundColor: colors.background,
  },
  openArea: {
    padding: spacing.md,
  },
  pressed: {
    backgroundColor: colors.surface,
  },
  cardTitle: {
    ...typography.heading,
    marginBottom: spacing.xs,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.xs,
  },
  meta: {
    ...typography.meta,
    flexShrink: 1,
  },
  origin: {
    ...typography.meta,
    marginTop: spacing.xs,
  },
  notes: {
    ...typography.body,
    marginTop: spacing.sm,
  },
  openLink: {
    ...typography.bodyStrong,
    marginTop: spacing.sm,
    textDecorationLine: 'underline',
  },
  cardActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
  },
  flexButton: {
    flex: 1,
  },
  waiting: {
    ...typography.meta,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
  },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.md,
  },
  modal: {
    width: '100%',
    maxWidth: 720,
    maxHeight: '92%',
    borderWidth: 3,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  modalContent: {
    padding: spacing.md,
  },
  modalTitle: {
    ...typography.title,
    marginBottom: spacing.xs,
  },
  modalSubtitle: {
    ...typography.body,
    color: colors.muted,
    marginBottom: spacing.md,
  },
  modalActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
});
