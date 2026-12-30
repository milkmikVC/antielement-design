import type { DesignSystemSimpleToken } from '@antielement/shared';

export interface ParsedMotionTokenSpec {
  kind: 'duration' | 'easing' | 'other';
  durationCss: string;
  easingCss: string;
  badgeLabel: string;
}

const SAFE_EASING_RE =
  /^(?:linear|ease(?:-in|-out|-in-out)?|step-start|step-end|steps\(\s*\d+(?:\s*,\s*[a-z-]+)?\s*\)|cubic-bezier\(\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*,\s*-?\d*\.?\d+\s*\))$/i;

export function parseMotionTokenSpec(rawName: string, rawValue: string | number): ParsedMotionTokenSpec {
  const val = String(rawValue ?? '').trim();
  const durMatch = val.match(/^(\d+(?:\.\d+)?)\s*(ms|s)?$/i);
  if (durMatch) {
    const num = Number.parseFloat(durMatch[1]!);
    const unit = (durMatch[2] ?? '').toLowerCase();
    if (Number.isFinite(num) && num >= 0) {
      if (unit === 's') {
        const ms = Math.round(num * 1000);
        return {
          kind: 'duration',
          durationCss: `${Math.max(40, Math.min(4000, ms))}ms`,
          easingCss: 'cubic-bezier(0.2, 0, 0, 1)',
          badgeLabel: `${num}s`,
        };
      }
      if (unit === 'ms' || /(?:dur|time|delay|speed|fast|slow|ms)/i.test(rawName) || num >= 16) {
        const ms = Math.round(num);
        return {
          kind: 'duration',
          durationCss: `${Math.max(40, Math.min(4000, ms))}ms`,
          easingCss: 'cubic-bezier(0.2, 0, 0, 1)',
          badgeLabel: `${ms}ms`,
        };
      }
    }
  }

  if (SAFE_EASING_RE.test(val)) {
    return {
      kind: 'easing',
      durationCss: '420ms',
      easingCss: val,
      badgeLabel: val.startsWith('cubic-bezier') ? 'curve' : 'ease',
    };
  }

  return {
    kind: 'other',
    durationCss: '280ms',
    easingCss: 'cubic-bezier(0.2, 0, 0, 1)',
    badgeLabel: 'motion',
  };
}

export function buildDsMotionPreviewCss(palette: {
  sectionBg: string;
  surfaceBg: string;
  border: string;
  subtle: string;
}): string {
  return `
      .ds-motion-card {
        gap: 10px;
      }
      .ds-motion-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .ds-motion-stage {
        position: relative;
        height: 44px;
        border-radius: 10px;
        background: ${palette.sectionBg};
        border: 1px solid ${palette.border};
        padding: 0 12px;
        display: flex;
        align-items: center;
        cursor: pointer;
        user-select: none;
        outline: none;
      }
      .ds-motion-stage:focus-visible {
        box-shadow: 0 0 0 2px rgba(26, 115, 232, 0.24);
      }
      .ds-motion-track {
        position: relative;
        width: 100%;
        height: 6px;
        border-radius: 999px;
        background: ${palette.surfaceBg};
        border: 1px solid ${palette.border};
      }
      .ds-motion-fill {
        position: absolute;
        inset: 0 auto 0 0;
        width: 14px;
        border-radius: 999px;
        background: var(--ae-ds-accent);
        opacity: 0.28;
        transition: width var(--ds-motion-dur, 260ms) var(--ds-motion-ease, cubic-bezier(0.2, 0, 0, 1));
      }
      .ds-motion-puck {
        position: absolute;
        top: 50%;
        left: 0;
        width: 14px;
        height: 14px;
        margin-top: -7px;
        border-radius: 999px;
        background: var(--ae-ds-accent);
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.16);
        transition: left var(--ds-motion-dur, 260ms) var(--ds-motion-ease, cubic-bezier(0.2, 0, 0, 1));
      }
      .ds-motion-stage:hover .ds-motion-fill,
      .ds-motion-stage:focus-visible .ds-motion-fill,
      .ds-motion-card[data-motion-active="1"] .ds-motion-fill {
        width: 100%;
      }
      .ds-motion-stage:hover .ds-motion-puck,
      .ds-motion-stage:focus-visible .ds-motion-puck,
      .ds-motion-card[data-motion-active="1"] .ds-motion-puck {
        left: calc(100% - 14px);
      }
      .ds-motion-hint {
        font-size: 10.5px;
        color: ${palette.subtle};
        display: flex;
        align-items: center;
        justify-content: space-between;
      }`;
}

export function renderDsMotionCardsHtml(
  items: DesignSystemSimpleToken[],
  helpers: {
    escapeHtmlText: (val: string) => string;
    escapeHtmlAttr: (val: string) => string;
    cleanUsageSnippet: (raw?: string) => string;
    renderNumericPill: (category: 'motion', token: DesignSystemSimpleToken) => string;
  },
): string {
  const cards = items
    .map((t) => {
      const spec = parseMotionTokenSpec(t.name, t.value);
      return `
          <div
            class="ds-token-card ds-motion-card"
            data-ds-motion-card="${helpers.escapeHtmlAttr(t.name)}"
            data-ds-motion-kind="${spec.kind}"
            style="--ds-motion-dur:${helpers.escapeHtmlAttr(spec.durationCss)};--ds-motion-ease:${helpers.escapeHtmlAttr(spec.easingCss)};"
          >
            <div class="ds-motion-head">
              <code class="ds-token-name">--${helpers.escapeHtmlText(t.name)}</code>
              ${helpers.renderNumericPill('motion', t)}
            </div>
            <div
              class="ds-motion-stage"
              role="button"
              tabindex="0"
              data-ds-motion-trigger="${helpers.escapeHtmlAttr(t.name)}"
              aria-label="Preview --${helpers.escapeHtmlAttr(t.name)} trajectory"
            >
              <div class="ds-motion-track">
                <div class="ds-motion-fill"></div>
                <div class="ds-motion-puck"></div>
              </div>
            </div>
            <div class="ds-motion-hint">
              <span>Hover or click to preview</span>
              <code>${helpers.escapeHtmlText(spec.badgeLabel)}</code>
            </div>
            ${t.usage ? `<div class="ds-token-usage">${helpers.escapeHtmlText(helpers.cleanUsageSnippet(t.usage))}</div>` : ''}
          </div>`;
    })
    .join('');
  return `<div class="ds-card-grid-3">${cards}</div>`;
}

export function buildDsMotionPreviewScript(): string {
  return `
      function pulseDsMotionCard(card) {
        if (!card) return;
        const wasActive = card.getAttribute('data-motion-active') === '1';
        card.setAttribute('data-motion-active', wasActive ? '0' : '1');
      }
      function updateDsMotionCardToken(name, rawValue) {
        const card = document.querySelector('[data-ds-motion-card="' + CSS.escape(name) + '"]');
        if (!card) return;
        const trimmed = String(rawValue || '').trim();
        const dm = trimmed.match(/^(\\d+(?:\\.\\d+)?)\\s*(ms|s)?$/i);
        if (dm) {
          const n = parseFloat(dm[1]);
          const u = (dm[2] || 'ms').toLowerCase();
          const ms = Math.max(40, Math.min(4000, Math.round(u === 's' ? n * 1000 : n)));
          card.style.setProperty('--ds-motion-dur', ms + 'ms');
        } else if (trimmed) {
          card.style.setProperty('--ds-motion-ease', trimmed);
        }
        pulseDsMotionCard(card);
      }
      document.addEventListener('click', (ev) => {
        const stage = ev.target && ev.target.closest ? ev.target.closest('[data-ds-motion-trigger]') : null;
        if (!stage) return;
        pulseDsMotionCard(stage.closest('[data-ds-motion-card]'));
      });
      document.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        const stage = ev.target && ev.target.closest ? ev.target.closest('[data-ds-motion-trigger]') : null;
        if (!stage) return;
        ev.preventDefault();
        pulseDsMotionCard(stage.closest('[data-ds-motion-card]'));
      });`;
}
