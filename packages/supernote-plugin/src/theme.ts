import {StyleSheet} from 'react-native';

/**
 * A deliberately monochrome, high-contrast theme for the Supernote's e-ink
 * display. There are no shadows, gradients or animated states.
 */
export const colors = {
  background: '#FFFFFF',
  text: '#000000',
  muted: '#333333',
  border: '#000000',
  surface: '#F2F2F2',
  inverseText: '#FFFFFF',
  disabled: '#777777',
  disabledSurface: '#E6E6E6',
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
};

export const typography = StyleSheet.create({
  title: {
    color: colors.text,
    fontSize: 24,
    fontWeight: '700',
  },
  heading: {
    color: colors.text,
    fontSize: 21,
    fontWeight: '700',
  },
  body: {
    color: colors.text,
    fontSize: 18,
    lineHeight: 26,
  },
  bodyStrong: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 26,
  },
  meta: {
    color: colors.muted,
    fontSize: 16,
    lineHeight: 23,
  },
  button: {
    color: colors.text,
    fontSize: 19,
    fontWeight: '700',
  },
  badge: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
});
