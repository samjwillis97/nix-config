import React from 'react';
import {
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  View,
  ViewStyle,
} from 'react-native';
import {colors, spacing, typography} from './theme';

export function Button({
  label,
  onPress,
  variant = 'secondary',
  disabled = false,
  compact = false,
  style,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'quiet';
  disabled?: boolean;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}): React.JSX.Element {
  const primary = variant === 'primary';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{disabled}}
      disabled={disabled}
      onPress={onPress}
      style={({pressed}) => [
        styles.button,
        compact && styles.buttonCompact,
        primary ? styles.buttonPrimary : styles.buttonSecondary,
        variant === 'quiet' && styles.buttonQuiet,
        disabled && styles.buttonDisabled,
        pressed && !disabled && (primary ? styles.pressedDark : styles.pressed),
        style,
      ]}>
      <Text
        numberOfLines={2}
        style={[
          styles.buttonLabel,
          primary && styles.buttonLabelPrimary,
          variant === 'quiet' && styles.buttonLabelQuiet,
          disabled && styles.buttonLabelDisabled,
        ]}>
        {label}
      </Text>
    </Pressable>
  );
}

export function Field({
  label,
  helper,
  multiline = false,
  style,
  ...inputProps
}: TextInputProps & {
  label: string;
  helper?: string;
}): React.JSX.Element {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        {...inputProps}
        multiline={multiline}
        placeholderTextColor={colors.disabled}
        selectionColor={colors.text}
        underlineColorAndroid="transparent"
        textAlignVertical={multiline ? 'top' : 'center'}
        style={[styles.input, multiline && styles.inputMultiline, style]}
      />
      {helper ? <Text style={styles.helper}>{helper}</Text> : null}
    </View>
  );
}

export function Notice({
  title,
  children,
  tone = 'info',
}: {
  title?: string;
  children: React.ReactNode;
  tone?: 'info' | 'warning' | 'success' | 'error';
}): React.JSX.Element {
  const label =
    tone === 'warning'
      ? 'Important'
      : tone === 'success'
        ? 'Done'
        : tone === 'error'
          ? 'Error'
          : 'Note';
  return (
    <View
      style={[
        styles.notice,
        tone === 'warning' && styles.noticeWarning,
        tone === 'error' && styles.noticeError,
        tone === 'success' && styles.noticeSuccess,
      ]}>
      <Text style={styles.noticeLabel}>{title ?? label}</Text>
      <View style={styles.noticeBody}>{children}</View>
    </View>
  );
}

export function NoticeText({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return <Text style={styles.noticeText}>{children}</Text>;
}

export function StatusBadge({
  label,
  filled = false,
}: {
  label: string;
  filled?: boolean;
}): React.JSX.Element {
  return (
    <View style={[styles.badge, filled && styles.badgeFilled]}>
      <Text style={[styles.badgeLabel, filled && styles.badgeLabelFilled]}>
        {label.toUpperCase()}
      </Text>
    </View>
  );
}

export function EmptyState({
  title,
  body,
}: {
  title: string;
  body: string;
}): React.JSX.Element {
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyBody}>{body}</Text>
    </View>
  );
}

export function ErrorBanner({
  message,
  actionLabel,
  onAction,
}: {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}): React.JSX.Element {
  return (
    <View style={styles.errorBanner} accessibilityLiveRegion="polite">
      <View style={styles.errorTextWrap}>
        <Text style={styles.errorTitle}>Error</Text>
        <Text style={styles.errorBody}>{message}</Text>
      </View>
      {actionLabel && onAction ? (
        <Button
          compact
          label={actionLabel}
          onPress={onAction}
          style={styles.errorAction}
        />
      ) : null}
    </View>
  );
}

export function SectionTitle({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Text accessibilityRole="header" style={styles.sectionTitle}>
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 56,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 2,
    borderColor: colors.border,
    borderRadius: 2,
    backgroundColor: colors.background,
  },
  buttonCompact: {
    minHeight: 48,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  buttonPrimary: {
    backgroundColor: colors.text,
  },
  buttonSecondary: {
    backgroundColor: colors.background,
  },
  buttonQuiet: {
    borderColor: colors.background,
  },
  buttonDisabled: {
    borderColor: colors.disabled,
    backgroundColor: colors.disabledSurface,
  },
  pressed: {
    backgroundColor: colors.surface,
  },
  pressedDark: {
    backgroundColor: colors.muted,
  },
  buttonLabel: {
    ...typography.button,
    textAlign: 'center',
  },
  buttonLabelPrimary: {
    color: colors.inverseText,
  },
  buttonLabelQuiet: {
    color: colors.muted,
  },
  buttonLabelDisabled: {
    color: colors.disabled,
  },
  field: {
    marginBottom: spacing.md,
  },
  fieldLabel: {
    ...typography.bodyStrong,
    marginBottom: spacing.xs,
  },
  input: {
    minHeight: 56,
    borderWidth: 2,
    borderColor: colors.border,
    borderRadius: 2,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    color: colors.text,
    backgroundColor: colors.background,
    fontSize: 19,
    lineHeight: 25,
  },
  inputMultiline: {
    minHeight: 132,
  },
  helper: {
    ...typography.meta,
    marginTop: spacing.xs,
  },
  notice: {
    borderWidth: 2,
    borderColor: colors.border,
    borderLeftWidth: 8,
    padding: spacing.md,
    marginBottom: spacing.md,
    backgroundColor: colors.surface,
  },
  noticeWarning: {
    borderLeftWidth: 12,
  },
  noticeError: {
    borderLeftWidth: 12,
    backgroundColor: colors.background,
  },
  noticeSuccess: {
    borderLeftWidth: 12,
  },
  noticeLabel: {
    ...typography.bodyStrong,
    marginBottom: spacing.xs,
  },
  noticeBody: {
    gap: spacing.xs,
  },
  noticeText: {
    ...typography.body,
  },
  badge: {
    alignSelf: 'flex-start',
    borderWidth: 2,
    borderColor: colors.border,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: 2,
  },
  badgeFilled: {
    backgroundColor: colors.text,
  },
  badgeLabel: {
    ...typography.badge,
    color: colors.text,
  },
  badgeLabelFilled: {
    color: colors.inverseText,
  },
  empty: {
    borderWidth: 2,
    borderColor: colors.border,
    padding: spacing.lg,
    marginVertical: spacing.md,
    backgroundColor: colors.background,
  },
  emptyTitle: {
    ...typography.heading,
    marginBottom: spacing.sm,
  },
  emptyBody: {
    ...typography.body,
    color: colors.muted,
  },
  errorBanner: {
    borderWidth: 2,
    borderColor: colors.border,
    borderLeftWidth: 12,
    padding: spacing.md,
    marginBottom: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  errorTextWrap: {
    flex: 1,
  },
  errorTitle: {
    ...typography.bodyStrong,
    marginBottom: spacing.xs,
  },
  errorBody: {
    ...typography.body,
  },
  errorAction: {
    minWidth: 132,
  },
  sectionTitle: {
    ...typography.heading,
    marginTop: spacing.md,
    marginBottom: spacing.sm,
  },
});
