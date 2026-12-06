import React, {useEffect, useRef, useState} from 'react';
import {StatusBar, StyleSheet, Text, View} from 'react-native';
import ConfigScreen from './src/screens/ConfigScreen';
import ReviewsScreen from './src/screens/ReviewsScreen';
import SendScreen from './src/screens/SendScreen';
import {closePluginView} from './src/sdk';
import {getEntryMode, subscribeEntryMode} from './src/entryMode';
import type {EntryMode} from './src/entryMode';
import {Button} from './src/ui';
import {colors, spacing, typography} from './src/theme';

const titles: Record<EntryMode, string> = {
  reviews: 'Reviews',
  send: 'Send to agent',
  config: 'Bridge settings',
};

function App(): React.JSX.Element {
  const [screen, setScreen] = useState<EntryMode>(() => getEntryMode());
  const [returnTo, setReturnTo] = useState<EntryMode | null>(null);
  const [entryKey, setEntryKey] = useState(0);
  const screenRef = useRef<EntryMode>(screen);

  useEffect(
    () =>
      subscribeEntryMode(next => {
        if (next === 'config') {
          if (screenRef.current !== 'config') {
            setReturnTo(screenRef.current);
          }
        } else {
          setReturnTo(null);
        }
        screenRef.current = next;
        setScreen(next);
        setEntryKey(key => key + 1);
      }),
    [],
  );

  const openConfig = () => {
    if (screen !== 'config') {
      setReturnTo(screen);
    }
    screenRef.current = 'config';
    setScreen('config');
  };

  const closeConfig = () => {
    const next = returnTo ?? getEntryMode();
    screenRef.current = next;
    setScreen(next);
    setReturnTo(null);
  };

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" backgroundColor={colors.background} />
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          {titles[screen]}
        </Text>
        <View style={styles.actions}>
          {screen === 'config' && returnTo ? (
            <Button compact label="Back" onPress={closeConfig} />
          ) : null}
          {screen !== 'config' ? (
            <Button compact label="Settings" onPress={openConfig} />
          ) : null}
          <Button
            compact
            label="Close"
            onPress={() => {
              closePluginView();
            }}
          />
        </View>
      </View>
      <View style={styles.body}>
        {screen === 'reviews' ? (
          <ReviewsScreen
            key={`reviews-${entryKey}`}
            onOpenConfig={openConfig}
          />
        ) : null}
        {screen === 'send' ? (
          <SendScreen key={`send-${entryKey}`} onOpenConfig={openConfig} />
        ) : null}
        {screen === 'config' ? (
          <ConfigScreen key={`config-${entryKey}`} />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 2,
    borderBottomColor: colors.border,
    backgroundColor: colors.background,
  },
  title: {
    ...typography.title,
    flex: 1,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  body: {
    flex: 1,
  },
});

export default App;
