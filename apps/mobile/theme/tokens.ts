// Verity design tokens, as specified in docs/design-system.md. Colors are
// per-theme (light/dark) roles; the spacing, radius, elevation and text scales
// are shared across both. Data-layer tones (badge, tool and event tones) map to
// roles through `toneColor`.

import { Platform } from 'react-native';

// 2 and 48 complete the design-system spacing scale (2 · 4 · 8 · 12 · 16 · 24 · 32 · 48).
const spacing = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 } as const;
// `sm`/`md`/`lg` predate the design system; the named radii are what new code uses.
const radius = {
  sm: 6,
  md: 10,
  lg: 16,
  pill: 999,
  tag: 6,
  tile: 10,
  control: 12,
  card: 16,
} as const;
// Floating: sheets, menus and dialogs. Glow is drawn per use with the role color
// it belongs to (signature for brand moments, action for the selected card,
// success/attention for status dots), in the dark theme only.
const elevation = {
  floating: {
    shadowColor: '#000000',
    shadowOpacity: 0.6,
    shadowRadius: 25,
    shadowOffset: { width: 0, height: 18 },
    elevation: 12,
  },
  glow: { shadowOpacity: 0.35, shadowRadius: 23, shadowOffset: { width: 0, height: 0 } },
} as const;
// The unscaled type ramp. The live theme's `text` is this ramp multiplied by the
// user's font-zoom factor (see lib/fontZoom.ts, applied via UnistylesRuntime).
// Typed as plain numbers (not `as const`) so the runtime can swap in scaled sizes.
export type TypeRamp = {
  micro: number;
  xs: number;
  sm: number;
  md: number;
  lg: number;
  xl: number;
};
const baseText: TypeRamp = { micro: 10, xs: 12, sm: 14, md: 16, lg: 20, xl: 28 };

// Inter, loaded in app/_layout.tsx from @expo-google-fonts/inter. Each weight is
// its own family, so a style picks the weight through `fontFamily` and never sets
// `fontWeight` as well — that would make iOS or the browser embolden it again.
// If loading fails, native falls back to the system font on its own; the browser
// would fall back to its default (often a serif), so the web gets an explicit
// system sans-serif chain behind each family.
const inter = (family: string): string =>
  Platform.OS === 'web' ? `${family}, system-ui, -apple-system, 'Segoe UI', sans-serif` : family;
const fonts = {
  regular: inter('Inter_400Regular'),
  semibold: inter('Inter_600SemiBold'),
  bold: inter('Inter_700Bold'),
  extrabold: inter('Inter_800ExtraBold'),
  mono: Platform.select({ ios: 'Menlo', default: 'monospace' }),
};

type TypeStyle = {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  textTransform?: 'uppercase';
  fontWeight?: '700';
};
export type TypeStyles = Record<
  | 'display'
  | 'title'
  | 'row'
  | 'body'
  | 'bodySmall'
  | 'button'
  | 'subtitle'
  | 'footnote'
  | 'caption'
  | 'eyebrow'
  | 'label'
  | 'code'
  | 'codeBold',
  TypeStyle
>;
// The named styles from docs/design-system.md § 3, unscaled. Colors are not
// part of a style: each component applies the role its spec names. Display uses
// ExtraBold, the nearest static weight to the specified 750.
const baseTypography: TypeStyles = {
  display: { fontFamily: fonts.extrabold, fontSize: 28, lineHeight: 32, letterSpacing: -0.98 },
  title: { fontFamily: fonts.bold, fontSize: 20, lineHeight: 25, letterSpacing: -0.4 },
  row: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 21, letterSpacing: 0 },
  body: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 22, letterSpacing: 0 },
  bodySmall: { fontFamily: fonts.regular, fontSize: 14, lineHeight: 20, letterSpacing: 0 },
  button: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 18, letterSpacing: 0 },
  subtitle: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 18, letterSpacing: 0 },
  footnote: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 17, letterSpacing: 0 },
  caption: { fontFamily: fonts.regular, fontSize: 10, lineHeight: 13, letterSpacing: 0 },
  eyebrow: {
    fontFamily: fonts.extrabold,
    fontSize: 11,
    lineHeight: 13,
    letterSpacing: 1.98,
    textTransform: 'uppercase',
  },
  label: {
    fontFamily: fonts.bold,
    fontSize: 11,
    lineHeight: 13,
    letterSpacing: 1.54,
    textTransform: 'uppercase',
  },
  code: { fontFamily: fonts.mono, fontSize: 14, lineHeight: 20, letterSpacing: 0 },
  // The system monospace family selects its bold face by weight.
  codeBold: {
    fontFamily: fonts.mono,
    fontSize: 14,
    lineHeight: 20,
    letterSpacing: 0,
    fontWeight: '700',
  },
};

// `fontScale` is the ⌘+/⌘−/⌘0 zoom factor (1 = default). It multiplies the type
// ramp above, the named `typography` styles, and every explicit
// `lineHeight`/`fontSize` literal in a themed StyleSheet, so text and its
// leading grow together. `text`, `typography` and `fontScale` are mutable (no
// `as const`) so UnistylesRuntime.updateTheme can rewrite them.
const shared = {
  spacing,
  radius,
  elevation,
  fonts,
  text: baseText,
  typography: baseTypography,
  fontScale: 1,
};

// Light is derived from the same roles and only has to stay readable: action,
// signature, success and attention are darker so text on them reaches 4.5:1.
const lightRoles = {
  background: '#f6f7fa',
  surface: '#ffffff',
  surfaceAlt: '#eef0f5',
  border: '#dde1ea',
  text: '#0d0f17',
  textMuted: '#4a4f62',
  textFaint: '#62677c',
  action: '#066a8c',
  actionLabel: '#055a78',
  onAction: '#ffffff',
  signature: '#b0107d',
  success: '#13744f',
  attention: '#d84f74',
  scrim: 'rgba(10,12,20,0.40)',
} as const;

// Dark is the designed theme: the website's neutrals, cyan for everything that
// can be tapped, pink only as the brand signature, red for problems and never
// amber.
const darkRoles = {
  background: '#07080d',
  surface: '#0c0e17',
  surfaceAlt: '#111422',
  border: '#22263a',
  text: '#f5f5f8',
  textMuted: '#a5a8b8',
  textFaint: '#80849a',
  action: '#18c8f5',
  actionLabel: '#6fdcf8',
  onAction: '#03141a',
  signature: '#ff18b7',
  success: '#2ee6a6',
  attention: '#ff5c8a',
  scrim: 'rgba(3,4,8,0.72)',
} as const;

const lightTheme = {
  ...shared,
  colors: {
    ...lightRoles,
  },
} as const;

const darkTheme = {
  ...shared,
  colors: {
    ...darkRoles,
  },
} as const;

/** The data layer's semantic tones (@verity/mobile `BadgeTone` and the tool and
 *  event tones of a session). */
export type Tone = 'idle' | 'active' | 'attention' | 'done' | 'danger';

/**
 * The role a tone is drawn in. There is one problem colour, so `attention` and
 * `danger` share it; the label next to the colour says which.
 */
export function toneColor(colors: { [K in keyof typeof darkRoles]: string }, tone: Tone): string {
  switch (tone) {
    case 'idle':
      return colors.textFaint;
    case 'active':
      return colors.action;
    case 'done':
      return colors.success;
    case 'attention':
    case 'danger':
      return colors.attention;
  }
}

export { lightTheme, darkTheme, baseText, baseTypography };
