/**
 * Curated Remix theme catalog and deterministic theme selection.
 */

/**
 * @typedef {{
 *   id?: string,
 *   label?: string,
 *   description?: string,
 *   mode?: string,
 *   colors?: Record<string, string>,
 *   fonts?: Record<string, string>,
 *   radius?: string,
 *   radiusPill?: string,
 *   [key: string]: unknown
 * }} RemixTheme
 */

/**
 * Eight distinct design directions. `colors.surface`, `colors.ink` and
 * `colors.accent` are the three anchor colors of each direction; supporting
 * tones keep borders, muted text and nested panels coherent.
 *
 * @type {RemixTheme[]}
 */
export const REMIX_THEMES = [
  {
    id: 'editorial-serif',
    label: 'Editorial Serif',
    description: 'Warm paper, generous serif headlines and a terracotta accent.',
    mode: 'light',
    colors: {
      surface: '#F7F4EC',
      surfaceAlt: '#EFEAE0',
      ink: '#1A1917',
      muted: '#6B665E',
      accent: '#B85032',
      accentInk: '#FFFBF4',
      accentSoft: '#F3E3DC',
      border: '#DED7CB',
      borderStrong: '#1A1917'
    },
    fonts: {
      display: "'Newsreader', 'New York', Georgia, 'Times New Roman', serif",
      body: "'Newsreader', 'New York', Georgia, 'Times New Roman', serif",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '4px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: '0 1px 2px rgba(26, 25, 23, 0.08)'
  },
  {
    id: 'swiss-minimal',
    label: 'Swiss Minimal',
    description: 'Crisp white, razor-sharp edges and a confident cobalt accent.',
    mode: 'light',
    colors: {
      surface: '#FFFFFF',
      surfaceAlt: '#F5F5F5',
      ink: '#111111',
      muted: '#6B7280',
      accent: '#2563EB',
      accentInk: '#FFFFFF',
      accentSoft: '#EFF6FF',
      border: '#E5E7EB',
      borderStrong: '#111111'
    },
    fonts: {
      display: "'Inter', 'SF Pro Display', -apple-system, BlinkMacSystemFont, sans-serif",
      body: "'Inter', 'SF Pro Text', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '0px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: 'none'
  },
  {
    id: 'neo-brutalist-mono',
    label: 'Neo-Brutalist Mono',
    description: 'Alabaster canvas, pitch-black bold borders and acid-lime pops.',
    mode: 'light',
    colors: {
      surface: '#F4F4F0',
      surfaceAlt: '#E8E8E2',
      ink: '#0D0D0D',
      muted: '#525252',
      accent: '#84CC16',
      accentInk: '#0D0D0D',
      accentSoft: '#ECFCCB',
      border: '#0D0D0D',
      borderStrong: '#0D0D0D'
    },
    fonts: {
      display: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace",
      body: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '0px',
    radiusPill: '999px',
    borderWidth: '2px',
    shadow: '4px 4px 0 0 #0D0D0D'
  },
  {
    id: 'soft-glass',
    label: 'Soft Glass',
    description: 'Cool misty panels, pillowy radii and an iris accent.',
    mode: 'light',
    colors: {
      surface: '#F1F5F9',
      surfaceAlt: '#E2E8F0',
      ink: '#0F172A',
      muted: '#64748B',
      accent: '#6366F1',
      accentInk: '#FFFFFF',
      accentSoft: '#E0E7FF',
      border: '#CBD5E1',
      borderStrong: '#0F172A'
    },
    fonts: {
      display: "'Plus Jakarta Sans', 'SF Pro Display', -apple-system, BlinkMacSystemFont, sans-serif",
      body: "'Plus Jakarta Sans', 'SF Pro Text', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '20px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: '0 12px 32px rgba(15, 23, 42, 0.08)'
  },
  {
    id: 'midnight-studio',
    label: 'Midnight Studio',
    description: 'Obsidian dark studio with ivory type and an amber glow.',
    mode: 'dark',
    colors: {
      surface: '#111318',
      surfaceAlt: '#1B1E25',
      ink: '#F5F5F7',
      muted: '#9CA3AF',
      accent: '#F59E0B',
      accentInk: '#18130A',
      accentSoft: '#2A2114',
      border: '#2A2E38',
      borderStrong: '#F5F5F7'
    },
    fonts: {
      display: "'Space Grotesk', 'SF Pro Display', -apple-system, BlinkMacSystemFont, sans-serif",
      body: "'Space Grotesk', 'SF Pro Text', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '12px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: '0 16px 40px rgba(0, 0, 0, 0.45)'
  },
  {
    id: 'botanical-calm',
    label: 'Botanical Calm',
    description: 'Sage paper, forest ink, emerald accents and soft botanical serifs.',
    mode: 'light',
    colors: {
      surface: '#F2F5F0',
      surfaceAlt: '#E8EEE4',
      ink: '#1A2E22',
      muted: '#5A6B5F',
      accent: '#10B981',
      accentInk: '#052E1A',
      accentSoft: '#DCFCE7',
      border: '#CBD5C8',
      borderStrong: '#1A2E22'
    },
    fonts: {
      display: "'Fraunces', Georgia, 'Times New Roman', serif",
      body: "'DM Sans', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '16px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: '0 10px 26px rgba(26, 46, 34, 0.08)'
  },
  {
    id: 'warm-sand',
    label: 'Warm Sand',
    description: 'Dune-toned canvas, espresso text and display serif accents.',
    mode: 'light',
    colors: {
      surface: '#FBF7F0',
      surfaceAlt: '#F4ECE0',
      ink: '#2C221E',
      muted: '#7A6A60',
      accent: '#C2410C',
      accentInk: '#FFF8F2',
      accentSoft: '#FDEBE0',
      border: '#E2D5C3',
      borderStrong: '#2C221E'
    },
    fonts: {
      display: "'Instrument Serif', Georgia, 'Times New Roman', serif",
      body: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '10px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: '0 8px 22px rgba(44, 34, 30, 0.08)'
  },
  {
    id: 'cobalt-blueprint',
    label: 'Cobalt Blueprint',
    description: 'Ice-blue drafting paper, navy ink, electric cobalt and mono details.',
    mode: 'light',
    colors: {
      surface: '#EFF6FF',
      surfaceAlt: '#E2EEFF',
      ink: '#0B1B3B',
      muted: '#5B6B8C',
      accent: '#1D4ED8',
      accentInk: '#FFFFFF',
      accentSoft: '#DBEAFE',
      border: '#BFDBFE',
      borderStrong: '#0B1B3B'
    },
    fonts: {
      display: "'IBM Plex Sans', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
      body: "'IBM Plex Sans', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'IBM Plex Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '6px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: '0 6px 18px rgba(11, 27, 59, 0.08)'
  }
];

/**
 * Cycles through the theme catalog, returning `count` distinct directions.
 * Each increment of `seed` rotates the starting point so tapping Remix gives
 * a fresh combination.
 *
 * @param {number} [count]
 * @param {number} [seed]
 * @returns {RemixTheme[]}
 */
export function pickRemixThemes(count = 3, seed = 0) {
  const total = REMIX_THEMES.length;
  const requested = Number.isFinite(Number(count)) ? Math.floor(Number(count)) : 3;
  if (requested <= 0) return [];
  const take = Math.min(requested, total);
  const numericSeed = Number.isFinite(Number(seed)) ? Math.floor(Number(seed)) : 0;
  const start = ((numericSeed % total) + total) % total;
  const stride = 3; // coprime with 8 -> full coverage and varied triples
  const picked = [];
  for (let i = 0; i < take; i += 1) {
    picked.push(REMIX_THEMES[(start + i * stride) % total]);
  }
  return picked;
}
