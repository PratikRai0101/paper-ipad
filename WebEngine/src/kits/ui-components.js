/**
 * Base UI / shadcn-style Paper JSX component kit (8 components).
 * Pure ES module; safe for the static component parser, jsxToSafeHtml and
 * PaperDocument.upsertComponent.
 */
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
