import React, {useCallback, useEffect, useState} from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {apiForConfig} from '../api';
import {ConfigValidationError} from '../configModel';
import {loadConfig} from '../configStore';
import {asScreenFailure, needsSettings, ScreenFailure} from '../errors';
import {
  currentScopeLabel,
  formatAge,
  oneLine,
  recentRequests,
  requestStatusLabel,
  requestTitle,
  scopeLabel,
} from '../format';
import {ensureInternetPermission} from '../permissions';
import {getCurrentLocation, CurrentLocation} from '../sdk';
import {
  Button,
  EmptyState,
  ErrorBanner,
  Field,
  Notice,
  NoticeText,
  SectionTitle,
  StatusBadge,
} from '../ui';
import {colors, spacing, typography} from '../theme';
import type {AgentRequest, RequestScope} from '../types';

type NoticeState =
  | {kind: 'success'; message: string}
  | {kind: 'error'; message: string}
  | null;

export default function SendScreen({
  onOpenConfig,
}: {
  onOpenConfig: () => void;
}): React.JSX.Element {
  const [location, setLocation] = useState<CurrentLocation | null>(null);
  const [locationFailure, setLocationFailure] = useState<ScreenFailure | null>(
    null,
  );
  const [loadingLocation, setLoadingLocation] = useState(true);
  const [scope, setScope] = useState<RequestScope>('page');
  const [instruction, setInstruction] = useState('');
  const [requests, setRequests] = useState<AgentRequest[]>([]);
  const [requestFailure, setRequestFailure] = useState<ScreenFailure | null>(
    null,
  );
  const [loadingRequests, setLoadingRequests] = useState(true);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<NoticeState>(null);

  const loadLocation = useCallback(async () => {
    setLoadingLocation(true);
    setLocationFailure(null);
    try {
      setLocation(await getCurrentLocation());
    } catch (error) {
      setLocation(null);
      setLocationFailure(asScreenFailure(error));
    } finally {
      setLoadingLocation(false);
    }
  }, []);

  const loadRequests = useCallback(async () => {
    setLoadingRequests(true);
    setRequestFailure(null);
    try {
      await ensureInternetPermission();
      const config = await loadConfig();
      if (config.token.trim() === '') {
        setRequests([]);
        setRequestFailure({
          kind: 'config',
          message: 'No device token is saved. Open Settings and enter it.',
        });
        return;
      }
      const all = await apiForConfig(config).listRequests();
      setRequests(recentRequests(all));
    } catch (error) {
      setRequestFailure(asScreenFailure(error));
    } finally {
      setLoadingRequests(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await loadLocation();
      await loadRequests();
    })().catch(() => undefined);
  }, [loadLocation, loadRequests]);

  const handleSend = async () => {
    setNotice(null);
    if (!location) {
      setNotice({
        kind: 'error',
        message: 'Open a note or document before sending a request.',
      });
      return;
    }
    setSending(true);
    try {
      await ensureInternetPermission();
      const config = await loadConfig();
      if (config.token.trim() === '') {
        throw new ConfigValidationError(
          'No device token is saved. Open Settings and enter it.',
        );
      }
      const created = await apiForConfig(config).createRequest({
        devicePath: location.devicePath,
        scope,
        page: scope === 'page' ? location.page : undefined,
        instruction,
      });
      setRequests(previous =>
        recentRequests(
          [created, ...previous.filter(request => request.id !== created.id)],
          20,
        ),
      );
      setNotice({
        kind: 'success',
        message:
          scope === 'page'
            ? `Sent page ${location.page} of ${location.fileName} to the agent.`
            : `Sent the whole ${
                location.isNote ? 'notebook' : 'document'
              } ${location.fileName} to the agent.`,
      });
      setInstruction('');
    } catch (error) {
      setNotice({kind: 'error', message: asScreenFailure(error).message});
    } finally {
      setSending(false);
    }
  };

  const scopeOptions: Array<{value: RequestScope; label: string}> = [
    {
      value: 'page',
      label: location ? `This page (${location.page})` : 'This page',
    },
    {
      value: 'notebook',
      label: location
        ? currentScopeLabel(location.devicePath)
        : 'Whole notebook or document',
    },
  ];

  const sendLabel = sending
    ? 'Sending...'
    : scope === 'page'
      ? 'Send this page'
      : location?.isNote
        ? 'Send whole notebook'
        : location
          ? 'Send whole document'
          : 'Send whole notebook or document';

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.flex}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled">
        <Notice title="How requests work">
          <NoticeText>
            A page request carries the current page number (1-based). A whole
            notebook or document request carries the full file. An agent claims
            the request and posts its status back to the bridge.
          </NoticeText>
        </Notice>

        <SectionTitle>Current file</SectionTitle>
        {loadingLocation ? (
          <Text style={styles.loading}>Reading the current file...</Text>
        ) : null}
        {locationFailure ? (
          <ErrorBanner
            message={locationFailure.message}
            actionLabel={
              needsSettings(locationFailure) ? 'Open settings' : 'Retry'
            }
            onAction={
              needsSettings(locationFailure)
                ? onOpenConfig
                : () => {
                    loadLocation();
                  }
            }
          />
        ) : null}
        {location ? (
          <View style={styles.currentCard}>
            <Text accessibilityRole="header" style={styles.currentName}>
              {location.fileName}
            </Text>
            <Text style={styles.meta}>
              Page {location.page} · {location.isNote ? 'Notebook' : 'Document'}
            </Text>
            <Text style={styles.path}>{location.devicePath}</Text>
          </View>
        ) : null}

        <SectionTitle>Choose what to send</SectionTitle>
        <View style={styles.scopeRow}>
          {scopeOptions.map(option => (
            <Button
              key={option.value}
              label={option.label}
              variant={scope === option.value ? 'primary' : 'secondary'}
              onPress={() => setScope(option.value)}
              disabled={!location && option.value === 'page'}
              style={styles.scopeButton}
            />
          ))}
        </View>

        <Field
          label="Instruction for the agent (optional)"
          value={instruction}
          onChangeText={setInstruction}
          placeholder="What should the agent do with this page or file?"
          multiline
          maxLength={2000}
          helper="Up to 2,000 characters. The instruction is sent with the request."
        />

        {notice?.kind === 'success' ? (
          <Notice tone="success">
            <NoticeText>{notice.message}</NoticeText>
          </Notice>
        ) : null}
        {notice?.kind === 'error' ? (
          <ErrorBanner message={notice.message} />
        ) : null}

        <Button
          label={sendLabel}
          variant="primary"
          onPress={() => {
            handleSend();
          }}
          disabled={sending || !location || loadingLocation}
        />

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionHeading}>Recent requests</Text>
          <Button
            compact
            label={loadingRequests ? 'Loading...' : 'Refresh'}
            onPress={() => {
              loadRequests();
            }}
            disabled={loadingRequests}
          />
        </View>

        {requestFailure ? (
          <ErrorBanner
            message={requestFailure.message}
            actionLabel={
              needsSettings(requestFailure) ? 'Open settings' : 'Retry'
            }
            onAction={
              needsSettings(requestFailure)
                ? onOpenConfig
                : () => {
                    loadRequests();
                  }
            }
          />
        ) : null}
        {loadingRequests ? (
          <Text style={styles.loading}>Loading recent requests...</Text>
        ) : null}
        {!loadingRequests && !requestFailure && requests.length === 0 ? (
          <EmptyState
            title="No requests yet"
            body="Send this page or the whole file, and its status will appear here."
          />
        ) : null}
        {requests.map(request => (
          <RequestCard key={request.id} request={request} />
        ))}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function RequestCard({request}: {request: AgentRequest}): React.JSX.Element {
  const active = request.status === 'open' || request.status === 'claimed';
  return (
    <View style={styles.requestCard}>
      <View style={styles.requestHeader}>
        <Text style={styles.requestTitle}>{requestTitle(request)}</Text>
        <StatusBadge
          label={requestStatusLabel(request.status)}
          filled={active}
        />
      </View>
      <Text style={styles.meta}>
        {scopeLabel(request)} · {formatAge(request.created_at)}
      </Text>
      <Text style={styles.instruction}>
        {oneLine(request.instruction, 240) || 'No instruction'}
      </Text>
      {request.result ? (
        <Text style={styles.result}>
          Result: {oneLine(request.result, 240)}
        </Text>
      ) : null}
      {request.failure_reason ? (
        <Text style={styles.result}>
          Failure: {oneLine(request.failure_reason, 240)}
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
  loading: {
    ...typography.body,
    color: colors.muted,
    marginBottom: spacing.md,
  },
  currentCard: {
    borderWidth: 2,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  currentName: {
    ...typography.heading,
  },
  meta: {
    ...typography.meta,
  },
  path: {
    ...typography.meta,
    marginTop: spacing.xs,
  },
  scopeRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  scopeButton: {
    flex: 1,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.xl,
    marginBottom: spacing.sm,
    gap: spacing.sm,
  },
  sectionHeading: {
    ...typography.heading,
    flex: 1,
  },
  requestCard: {
    borderWidth: 2,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  requestHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: spacing.xs,
  },
  requestTitle: {
    ...typography.bodyStrong,
    flex: 1,
  },
  instruction: {
    ...typography.body,
    marginTop: spacing.sm,
  },
  result: {
    ...typography.meta,
    marginTop: spacing.sm,
  },
});
