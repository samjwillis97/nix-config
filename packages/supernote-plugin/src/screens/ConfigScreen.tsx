import React, {useEffect, useState} from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {loadConfig, saveConfig} from '../configStore';
import {DEFAULT_BASE_URL, maskedToken, normalizeBaseUrl} from '../configModel';
import {Button, ErrorBanner, Field, Notice, NoticeText} from '../ui';
import {colors, spacing, typography} from '../theme';

type SaveStatus =
  | {kind: 'success'; message: string}
  | {kind: 'error'; message: string}
  | null;

export default function ConfigScreen(): React.JSX.Element {
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [token, setToken] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState<SaveStatus>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    loadConfig()
      .then(config => {
        if (!active) {
          return;
        }
        setBaseUrl(config.baseUrl);
        setToken(config.token);
      })
      .catch(error => {
        if (!active) {
          return;
        }
        setLoadError(
          error instanceof Error
            ? error.message
            : 'The saved settings could not be read.',
        );
      })
      .finally(() => {
        if (active) {
          setLoaded(true);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async () => {
    setStatus(null);
    const normalized = normalizeBaseUrl(baseUrl);
    if (!normalized) {
      setStatus({
        kind: 'error',
        message: 'Enter a complete http:// or https:// URL.',
      });
      return;
    }
    if (token.trim() === '') {
      setStatus({
        kind: 'error',
        message: 'Enter the device token from the bridge secrets file.',
      });
      return;
    }
    setSaving(true);
    try {
      await saveConfig({baseUrl: normalized, token: token.trim()});
      setBaseUrl(normalized);
      setStatus({
        kind: 'success',
        message: 'Saved in the plugin private directory.',
      });
      setLoadError(null);
    } catch (error) {
      setStatus({
        kind: 'error',
        message:
          error instanceof Error
            ? error.message
            : 'The settings could not be saved.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.flex}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled">
        <Text style={styles.intro}>
          The plugin uses the bridge device token. It can list and decide
          reviews and create and list requests.
        </Text>

        <Notice title="Private storage">
          <NoticeText>
            The API URL and token are stored only in this plugin&apos;s private
            directory. They are never written to Note, Document, INBOX or any
            other shared storage.
          </NoticeText>
        </Notice>

        {loadError ? <ErrorBanner message={loadError} /> : null}

        <Field
          label="Bridge API URL"
          value={baseUrl}
          onChangeText={setBaseUrl}
          placeholder={DEFAULT_BASE_URL}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          keyboardType="url"
          maxLength={2048}
          helper="The default is the teeny bridge. Use https:// unless you are testing a local bridge."
        />

        <Field
          label="Device token"
          value={token}
          onChangeText={setToken}
          placeholder={loaded ? 'Enter device token' : 'Loading...'}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          maxLength={4096}
          helper={
            token.trim() === ''
              ? 'The token value is hidden while you type and after it is saved.'
              : `Saved token: ${maskedToken(token)} (hidden).`
          }
        />

        {status?.kind === 'success' ? (
          <Notice tone="success">
            <NoticeText>{status.message}</NoticeText>
          </Notice>
        ) : null}
        {status?.kind === 'error' ? (
          <ErrorBanner message={status.message} />
        ) : null}

        <Button
          label={saving ? 'Saving...' : 'Save settings'}
          variant="primary"
          onPress={handleSave}
          disabled={saving || !loaded}
        />

        <View style={styles.footer}>
          <Text style={styles.footerText}>
            If the bridge rejects the token with HTTP 401, open this screen and
            save the device token again.
          </Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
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
  intro: {
    ...typography.body,
    marginBottom: spacing.md,
  },
  footer: {
    marginTop: spacing.lg,
    borderTopWidth: 2,
    borderTopColor: colors.border,
    paddingTop: spacing.md,
  },
  footerText: {
    ...typography.meta,
  },
});
