/**
 * Fuel & Card Tracker — Zero-dependency SVG & Bar Chart Helpers
 */
import { safeHtml, fmtMoney } from './domain.js';

export function renderBarList(items, { total = null, color = null, formatVal = v => fmtMoney(v), emptyText = 'No data' } = {}) {
  if (!items || !items.length) return `<div class="empty">${safeHtml(emptyText)}</div>`;
  const maxVal = total != null ? Math.max(1, total) : Math.max(1, ...items.map(i => Number(i.value) || 0));
  return items.map(it => {
    const val = Number(it.value) || 0;
    const pct = Math.max(0, Math.min(100, (val / maxVal) * 100));
    const share = total ? ` · ${Math.round((val / Math.max(1, total)) * 100)}%` : '';
    const fill = it.color || color || 'var(--accent-strong)';
    return `<div class="chart-bar-row">
      <div class="chart-bar-head"><span>${safeHtml(it.label)}</span><strong class="num">${safeHtml(formatVal(val))}${share}</strong></div>
      <div class="chart-bar-track"><i style="width:${val > 0 ? Math.max(2, pct) : 0}%;background:${safeHtml(fill)}"></i></div>
    </div>`;
  }).join('');
}

export function renderColumnChartSVG(points, { height = 175, formatVal = v => fmtMoney(v), accent = 'var(--accent-strong)' } = {}) {
  if (!points || !points.length) return '<div class="empty">No data</div>';
  const w = 520, padL = 12, padR = 12, padT = 24, padB = 26;
  const innerW = w - padL - padR;
  const innerH = height - padT - padB;
  const max = Math.max(1, ...points.map(p => Number(p.value) || 0));
  const slotW = innerW / points.length;
  const barW = Math.min(44, slotW * 0.58);

  const bars = points.map((p, i) => {
    const val = Number(p.value) || 0;
    const h = val > 0 ? Math.max(4, (val / max) * innerH) : 2;
    const x = padL + i * slotW + (slotW - barW) / 2;
    const y = padT + innerH - h;
    return `
      <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="5" fill="${safeHtml(p.color || accent)}" opacity="${val > 0 ? '0.92' : '0.25'}"></rect>
      <text x="${(x + barW / 2).toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle" fill="var(--ink)" font-size="10.5" font-weight="600">${val > 0 ? safeHtml(formatVal(val)) : ''}</text>
      <text x="${(x + barW / 2).toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="var(--muted)" font-size="10.5">${safeHtml(p.label)}</text>
    `;
  }).join('');

  return `<svg class="svg-chart" viewBox="0 0 ${w} ${height}" role="img" aria-label="Chart">${bars}</svg>`;
}

export function renderLineChartSVG(points, { height = 165, unit = '', color = 'var(--accent)', formatVal = v => v.toFixed(1) } = {}) {
  const valid = (points || []).filter(p => Number.isFinite(Number(p.value)));
  if (valid.length < 2) return '<div class="empty">Need at least 2 readings for a trend line</div>';
  const w = 520, padL = 42, padR = 16, padT = 18, padB = 26;
  const innerW = w - padL - padR;
  const innerH = height - padT - padB;
  const vals = valid.map(p => Number(p.value));
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = Math.max(0.5, max - min);
  const yMin = Math.max(0, min - span * 0.15);
  const yMax = max + span * 0.15;

  const coords = valid.map((p, i) => ({
    x: padL + (i / (valid.length - 1)) * innerW,
    y: padT + (1 - (Number(p.value) - yMin) / (yMax - yMin)) * innerH,
    ...p,
  }));
  const dPath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const dots = coords.map(c => `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4" fill="${safeHtml(color)}"><title>${safeHtml(c.label)}: ${safeHtml(formatVal(Number(c.value)))}${unit}</title></circle>`).join('');
  const labels = [0, Math.floor((coords.length - 1) / 2), coords.length - 1]
    .filter((v, i, a) => a.indexOf(v) === i)
    .map(idx => `<text x="${coords[idx].x.toFixed(1)}" y="${height - 7}" text-anchor="middle" fill="var(--muted)" font-size="10.5">${safeHtml(coords[idx].label)}</text>`).join('');

  return `<svg class="svg-chart" viewBox="0 0 ${w} ${height}" role="img" aria-label="Trend line">
    <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="var(--line)" stroke-dasharray="3 3"/>
    <line x1="${padL}" y1="${padT + innerH}" x2="${w - padR}" y2="${padT + innerH}" stroke="var(--line)"/>
    <text x="${padL - 6}" y="${padT + 4}" text-anchor="end" fill="var(--muted)" font-size="10">${safeHtml(formatVal(yMax))}${unit}</text>
    <text x="${padL - 6}" y="${padT + innerH + 4}" text-anchor="end" fill="var(--muted)" font-size="10">${safeHtml(formatVal(yMin))}${unit}</text>
    <path d="${dPath}" fill="none" stroke="${safeHtml(color)}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    ${dots}
    ${labels}
  </svg>`;
}
