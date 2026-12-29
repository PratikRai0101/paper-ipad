/**
 * Paper for iPad — Icon Pack + Base UI / shadcn-style Component Kit
 *
 * Zero-dependency, pure ES module for Node and browsers. All icons are 24×24
 * stroke SVGs drawn with `currentColor`. All UI kit entries are safe JSX
 * component modules compatible with Paper's static component parser,
 * `jsxToSafeHtml`, and `PaperDocument.upsertComponent`.
 */

/* ─────────────────────────── icon pack ─────────────────────────── */

function escapeAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildIconSvg(body, { size = 20, color = 'currentColor', strokeWidth = 1.8 } = {}) {
  const numericSize = Number(size);
  const resolvedSize = Number.isFinite(numericSize) && numericSize > 0 ? numericSize : 20;
  const numericStroke = Number(strokeWidth);
  const resolvedStroke = Number.isFinite(numericStroke) && numericStroke > 0 ? numericStroke : 1.8;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${escapeAttr(resolvedSize)}" height="${escapeAttr(resolvedSize)}" viewBox="0 0 24 24" fill="none" stroke="${escapeAttr(color)}" stroke-width="${escapeAttr(resolvedStroke)}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

const ICON_DEFINITIONS = [
  /* Navigation */
  {
    id: 'home',
    name: 'Home',
    category: 'Navigation',
    tags: ['house', 'start', 'dashboard'],
    body: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9 21v-6h6v6"/>'
  },
  {
    id: 'search',
    name: 'Search',
    category: 'Navigation',
    tags: ['find', 'magnifier', 'lookup'],
    body: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'
  },
  {
    id: 'menu',
    name: 'Menu',
    category: 'Navigation',
    tags: ['hamburger', 'bars', 'navigation'],
    body: '<path d="M4 6h16M4 12h16M4 18h16"/>'
  },
  {
    id: 'chevron-right',
    name: 'Chevron Right',
    category: 'Navigation',
    tags: ['next', 'arrow', 'forward'],
    body: '<path d="m9 18 6-6-6-6"/>'
  },
  {
    id: 'chevron-down',
    name: 'Chevron Down',
    category: 'Navigation',
    tags: ['expand', 'dropdown', 'arrow'],
    body: '<path d="m6 9 6 6 6-6"/>'
  },
  {
    id: 'arrow-right',
    name: 'Arrow Right',
    category: 'Navigation',
    tags: ['next', 'forward', 'direction'],
    body: '<path d="M5 12h14M13 6l6 6-6 6"/>'
  },
  {
    id: 'arrow-up-right',
    name: 'Arrow Up Right',
    category: 'Navigation',
    tags: ['external', 'open', 'diagonal'],
    body: '<path d="M7 17 17 7M8 7h9v9"/>'
  },
  {
    id: 'map-pin',
    name: 'Map Pin',
    category: 'Navigation',
    tags: ['location', 'place', 'pin'],
    body: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>'
  },
  {
    id: 'globe',
    name: 'Globe',
    category: 'Navigation',
    tags: ['world', 'language', 'international'],
    body: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>'
  },

  /* UI */
  {
    id: 'plus',
    name: 'Plus',
    category: 'UI',
    tags: ['add', 'new', 'create'],
    body: '<path d="M12 5v14M5 12h14"/>'
  },
  {
    id: 'x',
    name: 'X',
    category: 'UI',
    tags: ['close', 'dismiss', 'remove'],
    body: '<path d="M18 6 6 18M6 6l12 12"/>'
  },
  {
    id: 'check',
    name: 'Check',
    category: 'UI',
    tags: ['done', 'confirm', 'tick'],
    body: '<path d="m20 6-11 11-5-5"/>'
  },
  {
    id: 'settings',
    name: 'Settings',
    category: 'UI',
    tags: ['gear', 'preferences', 'config'],
    body: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>'
  },
  {
    id: 'sliders',
    name: 'Sliders',
    category: 'UI',
    tags: ['controls', 'adjust', 'tune'],
    body: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>'
  },
  {
    id: 'filter',
    name: 'Filter',
    category: 'UI',
    tags: ['funnel', 'sort', 'refine'],
    body: '<path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z"/>'
  },
  {
    id: 'refresh',
    name: 'Refresh',
    category: 'UI',
    tags: ['reload', 'sync', 'rotate'],
    body: '<path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/><path d="M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>'
  },
  {
    id: 'external-link',
    name: 'External Link',
    category: 'UI',
    tags: ['open', 'new tab', 'launch'],
    body: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14 21 3"/>'
  },
  {
    id: 'command',
    name: 'Command',
    category: 'UI',
    tags: ['shortcut', 'key', 'meta'],
    body: '<path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z"/>'
  },
  {
    id: 'eye',
    name: 'Eye',
    category: 'UI',
    tags: ['view', 'visible', 'preview'],
    body: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>'
  },
  {
    id: 'info',
    name: 'Info',
    category: 'UI',
    tags: ['help', 'about', 'details'],
    body: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>'
  },
  {
    id: 'alert-circle',
    name: 'Alert Circle',
    category: 'UI',
    tags: ['warning', 'attention', 'caution'],
    body: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>'
  },
  {
    id: 'check-circle',
    name: 'Check Circle',
    category: 'UI',
    tags: ['success', 'verified', 'complete'],
    body: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m22 4-10 10.01-3-3"/>'
  },
  {
    id: 'sun',
    name: 'Sun',
    category: 'UI',
    tags: ['light', 'brightness', 'theme'],
    body: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>'
  },
  {
    id: 'moon',
    name: 'Moon',
    category: 'UI',
    tags: ['dark', 'night', 'theme'],
    body: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>'
  },

  /* Media */
  {
    id: 'image',
    name: 'Image',
    category: 'Media',
    tags: ['photo', 'picture', 'gallery'],
    body: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>'
  },
  {
    id: 'video',
    name: 'Video',
    category: 'Media',
    tags: ['camera', 'movie', 'film'],
    body: '<path d="m23 7-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2"/>'
  },
  {
    id: 'play',
    name: 'Play',
    category: 'Media',
    tags: ['start', 'media', 'run'],
    body: '<path d="m6 3 14 9-14 9V3z"/>'
  },
  {
    id: 'pause',
    name: 'Pause',
    category: 'Media',
    tags: ['stop', 'media', 'hold'],
    body: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>'
  },
  {
    id: 'volume',
    name: 'Volume',
    category: 'Media',
    tags: ['sound', 'audio', 'speaker'],
    body: '<path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>'
  },
  {
    id: 'heart',
    name: 'Heart',
    category: 'Media',
    tags: ['like', 'favorite', 'love'],
    body: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>'
  },
  {
    id: 'star',
    name: 'Star',
    category: 'Media',
    tags: ['favorite', 'rating', 'bookmark'],
    body: '<path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>'
  },
  {
    id: 'bookmark',
    name: 'Bookmark',
    category: 'Media',
    tags: ['save', 'read later', 'favorite'],
    body: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>'
  },
  {
    id: 'share',
    name: 'Share',
    category: 'Media',
    tags: ['send', 'export', 'post'],
    body: '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/>'
  },

  /* Commerce */
  {
    id: 'credit-card',
    name: 'Credit Card',
    category: 'Commerce',
    tags: ['payment', 'billing', 'card'],
    body: '<rect x="1" y="4" width="22" height="16" rx="2"/><path d="M1 10h22"/>'
  },
  {
    id: 'shopping-bag',
    name: 'Shopping Bag',
    category: 'Commerce',
    tags: ['store', 'cart', 'shop'],
    body: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>'
  },
  {
    id: 'tag',
    name: 'Tag',
    category: 'Commerce',
    tags: ['label', 'price', 'offer'],
    body: '<path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5"/>'
  },
  {
    id: 'lock',
    name: 'Lock',
    category: 'Commerce',
    tags: ['secure', 'private', 'password'],
    body: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'
  },
  {
    id: 'unlock',
    name: 'Unlock',
    category: 'Commerce',
    tags: ['open', 'access', 'private'],
    body: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>'
  },
  {
    id: 'shield',
    name: 'Shield',
    category: 'Commerce',
    tags: ['secure', 'protection', 'safe'],
    body: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>'
  },
  {
    id: 'key',
    name: 'Key',
    category: 'Commerce',
    tags: ['access', 'password', 'token'],
    body: '<path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4"/>'
  },

  /* Dev */
  {
    id: 'terminal',
    name: 'Terminal',
    category: 'Dev',
    tags: ['console', 'shell', 'cli'],
    body: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>'
  },
  {
    id: 'code',
    name: 'Code',
    category: 'Dev',
    tags: ['developer', 'source', 'brackets'],
    body: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>'
  },
  {
    id: 'cpu',
    name: 'CPU',
    category: 'Dev',
    tags: ['chip', 'processor', 'hardware'],
    body: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/>'
  },
  {
    id: 'database',
    name: 'Database',
    category: 'Dev',
    tags: ['storage', 'data', 'sql'],
    body: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>'
  },
  {
    id: 'cloud',
    name: 'Cloud',
    category: 'Dev',
    tags: ['hosting', 'server', 'weather'],
    body: '<path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/>'
  },
  {
    id: 'wifi',
    name: 'Wifi',
    category: 'Dev',
    tags: ['network', 'wireless', 'signal'],
    body: '<path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><path d="M12 20h.01"/>'
  },
  {
    id: 'zap',
    name: 'Zap',
    category: 'Dev',
    tags: ['lightning', 'power', 'fast'],
    body: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>'
  },
  {
    id: 'flame',
    name: 'Flame',
    category: 'Dev',
    tags: ['fire', 'hot', 'trending'],
    body: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>'
  },

  /* Communication */
  {
    id: 'bell',
    name: 'Bell',
    category: 'Communication',
    tags: ['notification', 'alert', 'ring'],
    body: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>'
  },
  {
    id: 'mail',
    name: 'Mail',
    category: 'Communication',
    tags: ['email', 'inbox', 'message'],
    body: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>'
  },
  {
    id: 'message-circle',
    name: 'Message Circle',
    category: 'Communication',
    tags: ['chat', 'comment', 'bubble'],
    body: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>'
  },
  {
    id: 'send',
    name: 'Send',
    category: 'Communication',
    tags: ['message', 'paper plane', 'submit'],
    body: '<path d="m22 2-7 20-4-9-9-4 20-7z"/><path d="M22 2 11 13"/>'
  },
  {
    id: 'paperclip',
    name: 'Paperclip',
    category: 'Communication',
    tags: ['attachment', 'attach', 'file'],
    body: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>'
  },
  {
    id: 'link',
    name: 'Link',
    category: 'Communication',
    tags: ['chain', 'url', 'connect'],
    body: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>'
  },

  /* Layout */
  {
    id: 'sparkles',
    name: 'Sparkles',
    category: 'Layout',
    tags: ['magic', 'ai', 'shine'],
    body: '<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"/><path d="M5 3v4M3 5h4"/>'
  },
  {
    id: 'wand',
    name: 'Wand',
    category: 'Layout',
    tags: ['magic', 'pen', 'effects'],
    body: '<path d="m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72Z"/><path d="m14 7 3 3"/><path d="M5 6v4M19 14v4M10 2v2M7 8H3M21 16h-4M11 3H9"/>'
  },
  {
    id: 'layers',
    name: 'Layers',
    category: 'Layout',
    tags: ['stack', 'z-index', 'depth'],
    body: '<path d="m12 2 9 5-9 5-9-5 9-5z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>'
  },
  {
    id: 'grid',
    name: 'Grid',
    category: 'Layout',
    tags: ['layout', 'cards', 'gallery'],
    body: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'
  },
  {
    id: 'columns',
    name: 'Columns',
    category: 'Layout',
    tags: ['split', 'layout', 'panels'],
    body: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>'
  },
  {
    id: 'pen-tool',
    name: 'Pen Tool',
    category: 'Layout',
    tags: ['vector', 'bezier', 'anchor'],
    body: '<path d="m12 19 7-7 3 3-7 7-3-3z"/><path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="m2 2 7.586 7.586"/><circle cx="11" cy="11" r="2"/>'
  },
  {
    id: 'palette',
    name: 'Palette',
    category: 'Layout',
    tags: ['color', 'theme', 'swatch'],
    body: '<circle cx="13.5" cy="6.5" r="1"/><circle cx="17.5" cy="10.5" r="1"/><circle cx="8.5" cy="7.5" r="1"/><circle cx="6.5" cy="12.5" r="1"/><path d="M12 2a10 10 0 0 0 0 20 2.5 2.5 0 0 0 2.5-2.5V18a2 2 0 0 1 2-2h1.5A4 4 0 0 0 22 12a10 10 0 0 0-10-10z"/>'
  },

  /* Files */
  {
    id: 'folder',
    name: 'Folder',
    category: 'Files',
    tags: ['directory', 'files', 'project'],
    body: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>'
  },
  {
    id: 'file',
    name: 'File',
    category: 'Files',
    tags: ['document', 'page', 'paper'],
    body: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>'
  },
  {
    id: 'download',
    name: 'Download',
    category: 'Files',
    tags: ['save', 'import', 'arrow'],
    body: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>'
  },
  {
    id: 'upload',
    name: 'Upload',
    category: 'Files',
    tags: ['export', 'share', 'arrow'],
    body: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>'
  },
  {
    id: 'copy',
    name: 'Copy',
    category: 'Files',
    tags: ['duplicate', 'clone', 'clipboard'],
    body: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'
  },
  {
    id: 'trash',
    name: 'Trash',
    category: 'Files',
    tags: ['delete', 'remove', 'bin'],
    body: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6M14 11v6"/>'
  },
  {
    id: 'edit',
    name: 'Edit',
    category: 'Files',
    tags: ['pencil', 'write', 'modify'],
    body: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>'
  },
  {
    id: 'user',
    name: 'User',
    category: 'Files',
    tags: ['person', 'account', 'profile'],
    body: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'
  },
  {
    id: 'users',
    name: 'Users',
    category: 'Files',
    tags: ['team', 'people', 'group'],
    body: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>'
  },
  {
    id: 'clock',
    name: 'Clock',
    category: 'Files',
    tags: ['time', 'history', 'schedule'],
    body: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>'
  },
  {
    id: 'calendar',
    name: 'Calendar',
    category: 'Files',
    tags: ['date', 'schedule', 'event'],
    body: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'
  }
];

/** Built-in 72-icon pack (24×24, 2px stroke icons in `currentColor`). */
export const ICON_PACK = ICON_DEFINITIONS.map((icon) => ({
  ...icon,
  svg: buildIconSvg(icon.body, { strokeWidth: 2 })
}));

const ICON_BY_ID = new Map(ICON_PACK.map((icon) => [icon.id, icon]));

/**
 * Searches the built-in icon pack by free-text query and optional category.
 * Matching is case-insensitive; query terms all have to match.
 */
export function searchIcons(query = '', category = '') {
  const q = String(query ?? '').trim().toLowerCase();
  const cat = String(category ?? '').trim().toLowerCase();
  const terms = q ? q.split(/\s+/).filter(Boolean) : [];
  return ICON_PACK.filter((icon) => {
    if (cat && cat !== 'all' && icon.category.toLowerCase() !== cat) return false;
    if (!terms.length) return true;
    const haystack = `${icon.id} ${icon.name} ${icon.category} ${icon.tags.join(' ')}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/** Renders an icon as a standalone inline SVG string. Unknown ids return ''. */
export function renderIconSvg(iconId, { size = 20, color = 'currentColor', strokeWidth = 1.8 } = {}) {
  const id = String(iconId ?? '').trim().toLowerCase();
  const icon = ICON_BY_ID.get(id);
  if (!icon) return '';
  return buildIconSvg(icon.body, { size, color, strokeWidth });
}

/* ─────────────────────────── Base UI component kit ─────────────────────────── */

/** Production-grade Base UI / shadcn-style Paper JSX components. */
export const UI_KIT_COMPONENTS = [
  {
    id: 'kit-button',
    name: 'KitButton',
    category: 'Actions',
    desc: 'Primary, secondary, and ghost button using Paper color and radius tokens.',
    jsx: `/**
 * Primary, secondary, or ghost action button.
 * @param {string} [label="Button"] Button label
 * @control text
 * @param {"primary"|"secondary"|"ghost"} [variant="primary"] Visual style
 * @control select
 * @option primary
 * @option secondary
 * @option ghost
 * @param {"sm"|"md"|"lg"} [size="md"] Control size
 * @control select
 * @option sm
 * @option md
 * @option lg
 */
export function KitButton({ label = 'Button', variant = 'primary', size = 'md' }) {
  const padding = size === 'sm' ? '7px 12px' : size === 'lg' ? '13px 22px' : '10px 16px';
  const fontSize = size === 'sm' ? 12 : size === 'lg' ? 15 : 13;
  const palette = variant === 'secondary'
    ? { background: 'var(--color-surface, #FFFFFF)', color: 'var(--color-text, #181818)', border: '1px solid var(--color-border, rgba(24, 24, 24, 0.14))' }
    : variant === 'ghost'
      ? { background: 'transparent', color: 'var(--color-text, #181818)', border: '1px solid transparent' }
      : { background: 'var(--color-primary, #181818)', color: 'var(--color-on-primary, #FFFFFF)', border: '1px solid transparent' };
  return (
    <button
      type="button"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        padding,
        fontSize,
        fontWeight: 560,
        lineHeight: 1.2,
        fontFamily: 'var(--font-sans, -apple-system, BlinkMacSystemFont, sans-serif)',
        letterSpacing: '-0.01em',
        backgroundColor: palette.background,
        color: palette.color,
        border: palette.border,
        borderRadius: 'var(--radius-control, 10px)',
        cursor: 'pointer',
        whiteSpace: 'nowrap'
      }}
    >
      <slot>{label}</slot>
    </button>
  );
}`
  },
  {
    id: 'kit-badge',
    name: 'KitBadge',
    category: 'Status',
    desc: 'Compact pill badge with a status dot and four semantic tones.',
    jsx: `/**
 * Compact status badge with a leading dot.
 * @param {string} [label="Badge"] Badge text
 * @control text
 * @param {"neutral"|"accent"|"success"|"warning"} [tone="neutral"] Semantic tone
 * @control select
 * @option neutral
 * @option accent
 * @option success
 * @option warning
 */
export function KitBadge({ label = 'Badge', tone = 'neutral' }) {
  const toneMap = {
    neutral: { background: 'var(--color-surface-muted, #F4F4F5)', color: 'var(--color-text-muted, #525252)', dot: 'var(--color-text-muted, #737373)' },
    accent: { background: 'var(--color-accent-soft, #EEF2FF)', color: 'var(--color-accent, #3730A3)', dot: 'var(--color-accent, #4F46E5)' },
    success: { background: 'var(--color-success-soft, #ECFDF3)', color: 'var(--color-success, #067647)', dot: 'var(--color-success, #12B76A)' },
    warning: { background: 'var(--color-warning-soft, #FFFAEB)', color: 'var(--color-warning, #B54708)', dot: 'var(--color-warning, #F79009)' }
  };
  const palette = toneMap[tone] || toneMap.neutral;
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '3px 9px 3px 8px',
        borderRadius: 999,
        backgroundColor: palette.background,
        color: palette.color,
        fontSize: 11,
        fontWeight: 620,
        lineHeight: 1.35,
        letterSpacing: '0.03em',
        textTransform: 'uppercase',
        whiteSpace: 'nowrap'
      }}
    >
      <span style={{ display: 'block', width: 6, height: 6, borderRadius: 999, backgroundColor: palette.dot, flexShrink: 0 }} />
      <span><slot>{label}</slot></span>
    </span>
  );
}`
  },
  {
    id: 'kit-input',
    name: 'KitInput',
    category: 'Forms',
    desc: 'Labeled text field with placeholder and helper text.',
    jsx: `/**
 * Labeled single-line text input.
 * @param {string} [label="Email address"] Field label
 * @control text
 * @param {string} [placeholder="you@example.com"] Placeholder text
 * @control text
 * @param {string} [helper="We only use this for receipts and updates."] Helper text below the field
 * @control text
 */
export function KitInput({ label = 'Email address', placeholder = 'you@example.com', helper = 'We only use this for receipts and updates.' }) {
  return (
    <label
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        width: '100%',
        boxSizing: 'border-box',
        fontFamily: 'var(--font-sans, -apple-system, BlinkMacSystemFont, sans-serif)'
      }}
    >
      <span style={{ fontSize: 12, fontWeight: 600, lineHeight: 1.3, color: 'var(--color-text, #181818)' }}>{label}</span>
      <input
        type="text"
        placeholder={placeholder}
        style={{
          width: '100%',
          boxSizing: 'border-box',
          padding: '10px 12px',
          fontSize: 13,
          lineHeight: 1.4,
          fontFamily: 'inherit',
          color: 'var(--color-text, #181818)',
          backgroundColor: 'var(--color-surface, #FFFFFF)',
          border: '1px solid var(--color-border, rgba(24, 24, 24, 0.16))',
          borderRadius: 'var(--radius-control, 10px)',
          outline: 'none'
        }}
      />
      <span style={{ fontSize: 11, lineHeight: 1.4, color: 'var(--color-text-muted, #6B6B6B)' }}>{helper}</span>
    </label>
  );
}`
  },
  {
    id: 'kit-card',
    name: 'KitCard',
    category: 'Surfaces',
    desc: 'Flexbox card with title, subtitle, badge, default content slot, and named footer slot.',
    jsx: `/**
 * Surface card with header content, a default content slot, and a named footer slot.
 * @param {string} [title="Design system card"] Card title
 * @control text
 * @param {string} [subtitle="A calm surface for grouped content and actions."] Supporting subtitle
 * @control text
 * @param {string} [badge="New"] Header badge text
 * @control text
 */
export function KitCard({ title = 'Design system card', subtitle = 'A calm surface for grouped content and actions.', badge = 'New' }) {
  return (
    <article
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        width: '100%',
        boxSizing: 'border-box',
        padding: 18,
        backgroundColor: 'var(--color-surface, #FFFFFF)',
        color: 'var(--color-text, #181818)',
        border: '1px solid var(--color-border, rgba(24, 24, 24, 0.10))',
        borderRadius: 'var(--radius-card, 16px)',
        boxShadow: 'var(--shadow-card, 0 8px 24px rgba(0, 0, 0, 0.06))',
        fontFamily: 'var(--font-sans, -apple-system, BlinkMacSystemFont, sans-serif)'
      }}
    >
      <header style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 640, lineHeight: 1.25, letterSpacing: '-0.02em', color: 'var(--color-text, #181818)' }}>{title}</h3>
          <p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--color-text-muted, #6B6B6B)' }}>{subtitle}</p>
        </div>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: '3px 8px',
            borderRadius: 999,
            backgroundColor: 'var(--color-accent-soft, #EEF2FF)',
            color: 'var(--color-accent, #3730A3)',
            fontSize: 10,
            fontWeight: 650,
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
            whiteSpace: 'nowrap'
          }}
        >
          {badge}
        </span>
      </header>
      <div style={{ fontSize: 13, lineHeight: 1.55, color: 'var(--color-text-muted, #525252)' }}>
        <slot>
          <p style={{ margin: 0 }}>Drop text, fields, or components into the card body.</p>
        </slot>
      </div>
      <footer
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: 8,
          paddingTop: 12,
          borderTop: '1px solid var(--color-border, rgba(24, 24, 24, 0.08))'
        }}
      >
        <slot name="footer">
          <span style={{ fontSize: 11, color: 'var(--color-text-muted, #6B6B6B)' }}>Footer slot</span>
        </slot>
      </footer>
    </article>
  );
}`
  },
  {
    id: 'kit-switch',
    name: 'KitSwitch',
    category: 'Controls',
    desc: 'Tokenized toggle switch row with label, description, and checked state.',
    jsx: `/**
 * Toggle switch row with label and description.
 * @param {string} [label="Notifications"] Row label
 * @control text
 * @param {string} [description="Get a quiet summary of activity each morning."] Supporting description
 * @control text
 * @param {boolean} [checked=true] Whether the switch is on
 * @control toggle
 */
export function KitSwitch({ label = 'Notifications', description = 'Get a quiet summary of activity each morning.', checked = true }) {
  const trackColor = checked ? 'var(--color-primary, #181818)' : 'var(--color-border-strong, #D4D4D8)';
  const knobTransform = checked ? 'translateX(18px)' : 'translateX(0px)';
  return (
    <div
      role="switch"
      aria-checked={checked ? 'true' : 'false'}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 16,
        width: '100%',
        boxSizing: 'border-box',
        padding: '12px 14px',
        backgroundColor: 'var(--color-surface, #FFFFFF)',
        border: '1px solid var(--color-border, rgba(24, 24, 24, 0.10))',
        borderRadius: 'var(--radius-card, 14px)',
        fontFamily: 'var(--font-sans, -apple-system, BlinkMacSystemFont, sans-serif)'
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        <span style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.35, color: 'var(--color-text, #181818)' }}>{label}</span>
        <span style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--color-text-muted, #6B6B6B)' }}>{description}</span>
      </div>
      <span
        aria-hidden="true"
        style={{
          position: 'relative',
          display: 'inline-flex',
          alignItems: 'center',
          width: 40,
          height: 24,
          flexShrink: 0,
          borderRadius: 999,
          backgroundColor: trackColor,
          transition: 'background-color 160ms ease'
        }}
      >
        <span
          style={{
            display: 'block',
            width: 18,
            height: 18,
            marginLeft: 3,
            borderRadius: 999,
            backgroundColor: '#FFFFFF',
            boxShadow: '0 1px 3px rgba(0, 0, 0, 0.20)',
            transform: knobTransform,
            transition: 'transform 160ms ease'
          }}
        />
      </span>
    </div>
  );
}`
  },
  {
    id: 'kit-tabs',
    name: 'KitTabs',
    category: 'Navigation',
    desc: 'Segmented three-tab control with active state driven by activeIndex.',
    jsx: `/**
 * Segmented three-tab control.
 * @param {string} [tab1="Overview"] First tab label
 * @control text
 * @param {string} [tab2="Activity"] Second tab label
 * @control text
 * @param {string} [tab3="Settings"] Third tab label
 * @control text
 * @param {number} [activeIndex=0] Active tab index
 * @control select
 * @option 0
 * @option 1
 * @option 2
 * @min 0
 * @max 2
 * @step 1
 */
export function KitTabs({ tab1 = 'Overview', tab2 = 'Activity', tab3 = 'Settings', activeIndex = 0 }) {
  const base = {
    flex: '1 1 0',
    padding: '8px 12px',
    border: 'none',
    borderRadius: 'var(--radius-control, 8px)',
    fontFamily: 'inherit',
    fontSize: 12.5,
    fontWeight: 600,
    lineHeight: 1.3,
    cursor: 'pointer',
    transition: 'background-color 140ms ease, color 140ms ease'
  };
  const active = {
    backgroundColor: 'var(--color-surface, #FFFFFF)',
    color: 'var(--color-text, #181818)',
    boxShadow: '0 1px 2px rgba(0, 0, 0, 0.08)'
  };
  const idle = {
    backgroundColor: 'transparent',
    color: 'var(--color-text-muted, #6B6B6B)',
    boxShadow: 'none'
  };
  return (
    <div
      role="tablist"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: 4,
        backgroundColor: 'var(--color-surface-muted, #F4F4F5)',
        border: '1px solid var(--color-border, rgba(24, 24, 24, 0.08))',
        borderRadius: 'var(--radius-card, 12px)',
        fontFamily: 'var(--font-sans, -apple-system, BlinkMacSystemFont, sans-serif)'
      }}
    >
      <button type="button" role="tab" aria-selected={activeIndex === 0 ? 'true' : 'false'} style={{ ...base, ...(activeIndex === 0 ? active : idle) }}>{tab1}</button>
      <button type="button" role="tab" aria-selected={activeIndex === 1 ? 'true' : 'false'} style={{ ...base, ...(activeIndex === 1 ? active : idle) }}>{tab2}</button>
      <button type="button" role="tab" aria-selected={activeIndex === 2 ? 'true' : 'false'} style={{ ...base, ...(activeIndex === 2 ? active : idle) }}>{tab3}</button>
    </div>
  );
}`
  },
  {
    id: 'kit-alert',
    name: 'KitAlert',
    category: 'Feedback',
    desc: 'Inline status alert with title, message, and semantic tones.',
    jsx: `/**
 * Inline status alert.
 * @param {string} [title="Heads up"] Alert title
 * @control text
 * @param {string} [message="Changes are saved to your project automatically."] Alert message
 * @control text
 * @param {"info"|"success"|"warning"|"danger"} [tone="info"] Alert tone
 * @control select
 * @option info
 * @option success
 * @option warning
 * @option danger
 */
export function KitAlert({ title = 'Heads up', message = 'Changes are saved to your project automatically.', tone = 'info' }) {
  const toneMap = {
    info: { background: 'var(--color-info-soft, #EFF8FF)', border: '1px solid var(--color-info-border, #B2DDFF)', text: 'var(--color-info, #175CD3)', dot: 'var(--color-info, #2E90FA)' },
    success: { background: 'var(--color-success-soft, #ECFDF3)', border: '1px solid var(--color-success-border, #ABEFC6)', text: 'var(--color-success, #067647)', dot: 'var(--color-success, #12B76A)' },
    warning: { background: 'var(--color-warning-soft, #FFFAEB)', border: '1px solid var(--color-warning-border, #FEDF89)', text: 'var(--color-warning, #B54708)', dot: 'var(--color-warning, #F79009)' },
    danger: { background: 'var(--color-danger-soft, #FEF3F2)', border: '1px solid var(--color-danger-border, #FECDCA)', text: 'var(--color-danger, #B42318)', dot: 'var(--color-danger, #F04438)' },
    error: { background: 'var(--color-danger-soft, #FEF3F2)', border: '1px solid var(--color-danger-border, #FECDCA)', text: 'var(--color-danger, #B42318)', dot: 'var(--color-danger, #F04438)' }
  };
  const palette = toneMap[tone] || toneMap.info;
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        width: '100%',
        boxSizing: 'border-box',
        padding: '12px 14px',
        backgroundColor: palette.background,
        border: palette.border,
        borderRadius: 'var(--radius-card, 12px)',
        fontFamily: 'var(--font-sans, -apple-system, BlinkMacSystemFont, sans-serif)'
      }}
    >
      <span aria-hidden="true" style={{ display: 'block', width: 8, height: 8, marginTop: 4, borderRadius: 999, backgroundColor: palette.dot, flexShrink: 0 }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        <strong style={{ fontSize: 12.5, fontWeight: 650, lineHeight: 1.35, color: palette.text }}>{title}</strong>
        <span style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--color-text-muted, #525252)' }}>{message}</span>
      </div>
    </div>
  );
}`
  },
  {
    id: 'kit-avatar',
    name: 'KitAvatar',
    category: 'Identity',
    desc: 'Initials avatar with presence dot, name, and role.',
    jsx: `/**
 * Initials avatar with presence indicator, name, and role.
 * @param {string} [initials="AR"] Two-letter avatar initials
 * @control text
 * @param {string} [name="Ava Rivera"] Person name
 * @control text
 * @param {string} [role="Product Designer"] Role or subtitle
 * @control text
 * @param {"online"|"away"|"busy"|"offline"} [status="online"] Presence status
 * @control select
 * @option online
 * @option away
 * @option busy
 * @option offline
 */
export function KitAvatar({ initials = 'AR', name = 'Ava Rivera', role = 'Product Designer', status = 'online' }) {
  const statusList = {
    online: 'var(--color-success, #12B76A)',
    away: 'var(--color-warning, #F79009)',
    busy: 'var(--color-danger, #F04438)',
    offline: 'var(--color-text-subtle, #A3A3A3)'
  };
  const statusColor = statusList[status] || statusList.offline;
  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 10,
        fontFamily: 'var(--font-sans, -apple-system, BlinkMacSystemFont, sans-serif)'
      }}
    >
      <span
        style={{
          position: 'relative',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 36,
          height: 36,
          flexShrink: 0,
          borderRadius: 999,
          backgroundColor: 'var(--color-accent-soft, #EEF2FF)',
          color: 'var(--color-accent, #3730A3)',
          fontSize: 12,
          fontWeight: 650,
          letterSpacing: '0.02em'
        }}
      >
        {initials}
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: 10,
            height: 10,
            borderRadius: 999,
            backgroundColor: statusColor,
            border: '2px solid var(--color-surface, #FFFFFF)'
          }}
        />
      </span>
      <span style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
        <span style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.3, color: 'var(--color-text, #181818)' }}>{name}</span>
        <span style={{ fontSize: 11.5, lineHeight: 1.35, color: 'var(--color-text-muted, #6B6B6B)' }}>{role}</span>
      </span>
    </div>
  );
}`
  }
];
