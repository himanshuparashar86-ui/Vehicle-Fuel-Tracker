/**
 * Fuel & Card Tracker — Main Application Controller
 */
import {
  REWARD_RULES, VEHICLE_COLORS, defaultSettings, safeHtml, fmtMoney, fmtNum,
  todayISO, iso, dateLabel, shortDate, monthLabel, daysBetween,
  cycleBounds, cycleKeyFor, listRecentCycles, upcomingPaymentInfo,
  isEligibleFuel, rewardStatsForCycle, pointsWalletStats, rewardSummaryForRange,
  computeVehicleStats, evaluateReminder, evaluateDocument, uid,
} from './domain.js';
import {
  openDB, ensureDefaults, loadSnapshot, saveSettings, putOne, deleteOne,
  saveFuelRefillAtomic, deleteFuelRefillAtomic, deleteRedemptionAtomic,
  deleteCardTransactionAtomic, deleteExpenseAtomic, compressAndSaveReceipt,
  detectLegacyFuelTrackerDB, applyBulkWrite, resetAllData,
  saveWeeklyAutoSnapshot, getWeeklyAutoSnapshot,
} from './db.js';
import {
  detectImportFormat, parseFuelTrackerV1, parseFuelLogBackup,
  parseFuelLogRefuelsCsv, parseFuelLogExpensesCsv, buildImportPreview,
} from './migration.js';
import {
  serializeUnifiedBackup, shareOrDownloadFile, triggerDownload,
  exportRefillsCsv, exportExpensesCsv, exportCardTxnsCsv,
} from './backup.js';
import { renderBarList, renderColumnChartSVG, renderLineChartSVG } from './charts.js';
import { setLang, getLang, t } from './i18n.js';
import { createModalController } from './modals.js';

let state = {
  settings: defaultSettings(),
  migrations: [],
  vehicles: [],
  creditCards: [],
  fuelRefills: [],
  cardTransactions: [],
  cardStatements: [],
  rewardRedemptions: [],
  vehicleExpenses: [],
  reminders: [],
  vehicleDocuments: [],
};

let legacySnapshot = null;
let currentView = 'dashboard';
let dashMode = 'month'; // 'month' | 'year' | 'all'
let dashMonth = todayISO().slice(0, 7);
let dashYear = todayISO().slice(0, 4);
let vehFilter = 'active';
let fuelTab = 'refills'; // 'refills' | 'expenses'
let fuelVehFilter = 'ALL';
let fuelPeriodFilter = 'ALL';
let cardsTab = 'cycles'; // 'cycles' | 'rewards'
let txnFilters = { card: 'ALL', vehicle: 'ALL', kind: 'ALL', period: 'ALL', month: todayISO().slice(0, 7), from: '', to: '' };
let remTab = 'reminders'; // 'reminders' | 'documents'
let reportTab = 'overview'; // 'overview' | 'mileage' | 'cycles' | 'prices'
let reportRange = { from: todayISO().slice(0, 7) + '-01', to: todayISO(), vehicle: 'ALL' };
let pendingImportMode = 'merge';

const $ = id => document.getElementById(id);
const toast = (msg) => {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2600);
};

const modals = createModalController({
  getState: () => state,
  refresh: reloadAndRender,
  toast,
});

function vehById(id) { return state.vehicles.find(v => v.id === id); }
function cardById(id) { return state.creditCards.find(c => c.id === id); }

function applyThemeAndLang() {
  const theme = state.settings.theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.setAttribute('lang', state.settings.lang === 'hi' ? 'hi' : 'en');
  setLang(state.settings.lang);
  $('metaThemeColor')?.setAttribute('content', theme === 'dark' ? '#0f1414' : '#f3f6f5');
  const tBtn = $('sideThemeBtn'), topT = $('topThemeBtn');
  if (tBtn) tBtn.textContent = theme === 'dark' ? '☀ Light' : '☾ Dark';
  if (topT) topT.textContent = theme === 'dark' ? '☀' : '☾';
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key, el.textContent);
  });
  updateNetworkBadge();
}

function updateNetworkBadge() {
  const el = $('networkStatus');
  if (!el) return;
  const online = navigator.onLine;
  el.textContent = online ? t('online_ready') : t('offline_mode');
  el.classList.toggle('offline', !online);
}

function navigate(viewName) {
  let target = viewName;
  if (viewName === 'rewards') {
    cardsTab = 'rewards';
    target = 'cards';
  }
  currentView = target;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${target}`));
  document.querySelectorAll('#sidebarNav button[data-nav], #bottomNav button[data-nav]').forEach(b => {
    const match = (viewName === 'rewards') ? (b.dataset.nav === 'rewards') : (b.dataset.nav === target);
    b.classList.toggle('active', match);
  });
  renderCurrentView();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

async function reloadAndRender() {
  state = await loadSnapshot();
  applyThemeAndLang();
  renderBanners();
  renderCurrentView();
}

function renderCurrentView() {
  switch (currentView) {
    case 'dashboard': renderDashboard(); break;
    case 'vehicles': renderVehicles(); break;
    case 'fuel': renderFuelLog(); break;
    case 'cards': renderCards(); break;
    case 'transactions': renderTransactions(); break;
    case 'reports': renderReports(); break;
    case 'reminders': renderReminders(); break;
    case 'settings': renderSettings(); break;
  }
}

// ── Banners (Legacy migration + Weekly backup) ───────────────────────────────
function renderBanners() {
  const host = $('globalBanners');
  const parts = [];
  if (legacySnapshot && !state.settings.migratedFromV1) {
    const count = (legacySnapshot.transactions || []).length;
    parts.push(`
      <div class="banner">
        <div>
          <b>${safeHtml(t('migrate_title'))}</b>
          <p>${count} transaction(s) found in FuelTrackerDB_v1. Original data stays untouched.</p>
        </div>
        <button class="btn small" id="bannerMigrateBtn">${safeHtml(t('migrate_btn'))}</button>
      </div>
    `);
  }
  if (state.settings.weeklyAutoBackup) {
    const last = state.settings.lastBackupAt || state.settings.lastAutoBackupAt;
    const days = last ? daysBetween(last.slice(0, 10), todayISO()) : 999;
    const hasData = state.fuelRefills.length > 0 || state.cardTransactions.length > 0;
    if (hasData && days >= 7) {
      parts.push(`
        <div class="banner warn">
          <div>
            <b>${safeHtml(t('backup_due_title'))}</b>
            <p>${last ? `Last backup ${days} days ago.` : 'No backup exported yet.'} Tap to save or share a safe copy.</p>
          </div>
          <button class="btn small" id="bannerBackupBtn">${safeHtml(t('backup_now'))}</button>
        </div>
      `);
    }
  }
  host.innerHTML = parts.join('');
  host.querySelector('#bannerMigrateBtn')?.addEventListener('click', startLegacyMigration);
  host.querySelector('#bannerBackupBtn')?.addEventListener('click', doJsonBackup);
}

// ── 1. Dashboard ─────────────────────────────────────────────────────────────
function renderDashboard() {
  const el = $('view-dashboard');
  const matchPeriod = (date) => {
    if (!date) return false;
    if (dashMode === 'month') return date.startsWith(dashMonth);
    if (dashMode === 'year') return date.startsWith(dashYear);
    return true;
  };
  const refills = state.fuelRefills.filter(r => matchPeriod(r.date));
  const cardTxns = state.cardTransactions.filter(x => matchPeriod(x.date));
  const totalFuelSpend = refills.reduce((s, r) => s + Number(r.totalAmount || 0), 0);
  const totalCardSpend = cardTxns.reduce((s, x) => s + Number(x.amount || 0), 0);
  const totalLitres = refills.filter(r => r.fuelUnit !== 'kg').reduce((s, r) => s + (Number(r.litres) || 0), 0);
  const totalKg = refills.filter(r => r.fuelUnit === 'kg').reduce((s, r) => s + (Number(r.litres) || 0), 0);

  const activeVehicles = state.vehicles.filter(v => !v.archived);
  const vehStats = activeVehicles.map(v => ({ v, st: computeVehicleStats(state.fuelRefills, v, dashMode === 'month' ? { fromDate: dashMonth + '-01', toDate: dashMonth + '-31' } : dashMode === 'year' ? { fromDate: dashYear + '-01-01', toDate: dashYear + '-12-31' } : {}) }));
  const totalKm = vehStats.reduce((s, x) => s + x.st.distance, 0);

  const vehSpendItems = activeVehicles.map(v => ({
    label: v.name,
    color: v.color,
    value: refills.filter(r => r.vehicleId === v.id).reduce((s, r) => s + Number(r.totalAmount || 0), 0),
  })).sort((a, b) => b.value - a.value);

  const cardSpendItems = state.creditCards.map(c => ({
    label: c.name,
    value: cardTxns.filter(x => x.cardId === c.id).reduce((s, x) => s + Number(x.amount || 0), 0),
  }));

  const upcomingPays = state.creditCards.flatMap(c => upcomingPaymentInfo(c, state.cardStatements, state.cardTransactions));
  const upcomingAlerts = [
    ...state.reminders.filter(r => r.status !== 'done').map(r => {
      const v = vehById(r.vehicleId);
      const ev = evaluateReminder(r, v?.currentOdometer || 0);
      return { kind: 'rem', title: r.title, sub: `${v?.name || ''}${ev.dueDate ? ' · ' + shortDate(ev.dueDate) : ''}${ev.dueOdo ? ' · ' + fmtNum(ev.dueOdo, 0) + ' km' : ''}`, state: ev.state };
    }),
    ...state.vehicleDocuments.map(d => {
      const v = vehById(d.vehicleId);
      const ev = evaluateDocument(d);
      return { kind: 'doc', title: d.type === 'Other' ? (d.customName || 'Document') : d.type, sub: `${v?.name || ''} · ${shortDate(d.expiryDate)} (${ev.daysLeft < 0 ? Math.abs(ev.daysLeft) + 'd ago' : 'in ' + ev.daysLeft + 'd'})`, state: ev.state };
    }),
  ].filter(a => a.state === 'overdue' || a.state === 'due_soon');

  const recentRefills = [...state.fuelRefills].sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || ''))).slice(0, 5);
  const recentTxns = [...state.cardTransactions].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);

  const volStr = [totalLitres > 0 ? `${fmtNum(totalLitres, 1)} L` : '', totalKg > 0 ? `${fmtNum(totalKg, 1)} kg` : ''].filter(Boolean).join(' + ') || '—';

  el.innerHTML = `
    <div class="page-head">
      <div>
        <h2>${safeHtml(t('nav_dashboard'))}</h2>
        <p class="sub">${dashMode === 'month' ? monthLabel(dashMonth) : dashMode === 'year' ? dashYear : t('all_time')}</p>
      </div>
      <div class="actions">
        <div class="tabs" id="dashTabs">
          <button class="${dashMode === 'month' ? 'active' : ''}" data-mode="month">${safeHtml(t('month'))}</button>
          <button class="${dashMode === 'year' ? 'active' : ''}" data-mode="year">${safeHtml(t('year'))}</button>
          <button class="${dashMode === 'all' ? 'active' : ''}" data-mode="all">${safeHtml(t('all_time'))}</button>
        </div>
        ${dashMode === 'month' ? `<input type="month" id="dashMonthIn" value="${dashMonth}" style="min-height:38px;padding:6px 10px;border-radius:10px;border:1px solid var(--line-strong);background:var(--surface);color:var(--ink)">` : ''}
        ${dashMode === 'year' ? `<input type="number" id="dashYearIn" min="2015" max="2040" value="${dashYear}" style="width:92px;min-height:38px;padding:6px 10px;border-radius:10px;border:1px solid var(--line-strong);background:var(--surface);color:var(--ink)">` : ''}
        <button class="btn small" data-action="open-refill">＋ ${safeHtml(t('add_fuel'))}</button>
      </div>
    </div>

    <div class="grid-4">
      <div class="kpi"><span class="kpi-label">${safeHtml(t('kpi_fuel_spend'))}</span><strong class="kpi-val">${fmtMoney(totalFuelSpend)}</strong><span class="kpi-sub">${refills.length} refill(s)</span></div>
      <div class="kpi"><span class="kpi-label">${safeHtml(t('kpi_card_spend'))}</span><strong class="kpi-val">${fmtMoney(totalCardSpend)}</strong><span class="kpi-sub">${cardTxns.length} txn(s)</span></div>
      <div class="kpi"><span class="kpi-label">${safeHtml(t('kpi_litres'))}</span><strong class="kpi-val">${volStr}</strong><span class="kpi-sub">${refills.some(r => !r.litres) ? 'Some legacy entries lack qty' : 'Logged volume'}</span></div>
      <div class="kpi"><span class="kpi-label">${safeHtml(t('kpi_distance'))}</span><strong class="kpi-val">${totalKm > 0 ? fmtNum(totalKm, 0) + ' km' : '—'}</strong><span class="kpi-sub">${totalKm > 0 && totalFuelSpend > 0 ? fmtMoney(totalFuelSpend / totalKm, 2) + '/km' : t('insufficient_data')}</span></div>
    </div>

    <div class="sec-title"><h3>${safeHtml(t('dash_mileage'))}</h3><button class="btn ghost small" data-goto="vehicles">Manage →</button></div>
    <div class="grid-3">
      ${vehStats.map(({ v, st }) => {
        const allSt = computeVehicleStats(state.fuelRefills, v);
        return `<div class="panel panel-tight">
          <div class="row"><span class="list-title"><i class="veh-dot" style="background:${safeHtml(v.color)}"></i>${safeHtml(v.name)}</span><span class="pill muted">${safeHtml(v.fuelType)}</span></div>
          <div style="font-size:20px;font-weight:750;margin:8px 0 2px" class="num">${allSt.avgMileage ? `${allSt.avgMileage.toFixed(1)} km/${allSt.unit}` : safeHtml(t('insufficient_data'))}</div>
          <div class="sub">${st.totalSpend > 0 ? `Period: ${fmtMoney(st.totalSpend)}` : 'No spend in period'}${allSt.costPerKm ? ` · ${fmtMoney(allSt.costPerKm, 2)}/km` : ''}</div>
        </div>`;
      }).join('') || `<div class="panel empty">${safeHtml(t('no_data'))}</div>`}
    </div>

    <div class="panel" style="margin-top:12px">
      <div class="row" style="margin-bottom:10px">
        <div><b>🎁 ${safeHtml(t('rewards_wallet'))}</b><div class="sub">SBI BPCL Octane points carry forward across billing cycles</div></div>
        <button class="btn secondary small" data-goto="rewards">${safeHtml(t('rewards_manage'))}</button>
      </div>
      <div class="grid-2">
        ${state.creditCards.map(c => {
          const w = pointsWalletStats(state.cardTransactions, state.rewardRedemptions, c);
          const cy = rewardStatsForCycle(state.cardTransactions, c);
          return `<div class="metric-box" style="padding:11px 12px">
            <div class="row"><small style="font-weight:620">${safeHtml(c.name)}</small><span class="pill">${cy.points.toLocaleString('en-IN')} / 2,500 cycle</span></div>
            <strong style="font-size:19px;margin-top:4px">${w.balance.toLocaleString('en-IN')} pts <span class="sub" style="font-weight:500">(${fmtMoney(w.value)})</span></strong>
            <div class="sub">Surcharge waiver: ${fmtMoney(cy.surcharge)} / ₹100</div>
          </div>`;
        }).join('')}
      </div>
    </div>

    <div class="grid-2" style="margin-top:12px">
      <div class="panel">
        <div class="row" style="margin-bottom:8px"><b>${safeHtml(t('dash_veh_spend'))}</b><span class="sub">${fmtMoney(totalFuelSpend)}</span></div>
        ${renderBarList(vehSpendItems, { total: totalFuelSpend || 1, emptyText: t('no_data') })}
      </div>
      <div class="panel">
        <div class="row" style="margin-bottom:8px"><b>${safeHtml(t('dash_card_spend'))}</b><span class="sub">${fmtMoney(totalCardSpend)}</span></div>
        ${renderBarList(cardSpendItems, { total: totalCardSpend || 1, color: 'var(--amber)', emptyText: t('no_data') })}
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="row" style="margin-bottom:8px"><b>${safeHtml(t('dash_upcoming_pay'))}</b><button class="btn ghost small" data-goto="cards">Cards →</button></div>
        ${upcomingPays.length ? upcomingPays.slice(0, 4).map(p => `
          <div class="list-item">
            <div class="list-main">
              <div class="list-title">${safeHtml(p.cardName)} <span class="pill ${p.daysUntilDue < 0 ? 'danger' : p.daysUntilDue <= 7 ? 'warn' : ''}">${p.daysUntilDue < 0 ? 'Overdue' : `Due in ${p.daysUntilDue}d`}</span></div>
              <div class="list-meta">Statement ${shortDate(p.statementDate)} · Due ${dateLabel(p.dueDate)}</div>
            </div>
            <div class="list-right"><div class="list-amt">${fmtMoney(p.amountDue)}</div></div>
          </div>
        `).join('') : '<div class="empty">No unpaid balances due.</div>'}
      </div>
      <div class="panel">
        <div class="row" style="margin-bottom:8px"><b>${safeHtml(t('dash_upcoming_rem'))}</b><button class="btn ghost small" data-goto="reminders">All →</button></div>
        ${upcomingAlerts.length ? upcomingAlerts.slice(0, 5).map(a => `
          <div class="list-item">
            <div class="list-main">
              <div class="list-title">${safeHtml(a.title)} <span class="pill ${a.state === 'overdue' ? 'danger' : 'warn'}">${a.state === 'overdue' ? t('rem_overdue') : t('rem_due_soon')}</span></div>
              <div class="list-meta">${safeHtml(a.sub)}</div>
            </div>
          </div>
        `).join('') : '<div class="empty">All reminders & documents are on track.</div>'}
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="row" style="margin-bottom:8px"><b>${safeHtml(t('dash_recent_refills'))}</b><button class="btn ghost small" data-goto="fuel">View all →</button></div>
        ${recentRefills.length ? recentRefills.map(refillRowHTML).join('') : `<div class="empty">${safeHtml(t('no_data'))}</div>`}
      </div>
      <div class="panel">
        <div class="row" style="margin-bottom:8px"><b>${safeHtml(t('dash_recent_txns'))}</b><button class="btn ghost small" data-goto="transactions">View all →</button></div>
        ${recentTxns.length ? recentTxns.map(cardTxnRowHTML).join('') : `<div class="empty">${safeHtml(t('no_data'))}</div>`}
      </div>
    </div>
  `;

  el.querySelectorAll('#dashTabs button').forEach(b => b.addEventListener('click', () => { dashMode = b.dataset.mode; renderDashboard(); }));
  el.querySelector('#dashMonthIn')?.addEventListener('change', e => { dashMonth = e.target.value; renderDashboard(); });
  el.querySelector('#dashYearIn')?.addEventListener('change', e => { dashYear = e.target.value; renderDashboard(); });
  el.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => navigate(b.dataset.goto)));
  wireListActions(el);
}

// ── Shared Row Templates & Action Wiring ─────────────────────────────────────
function refillRowHTML(r) {
  const v = vehById(r.vehicleId);
  const c = r.cardId ? cardById(r.cardId) : null;
  const badges = [];
  if (r.isTankFull) badges.push('<span class="pill ok">Full</span>');
  if (r.isFuelLightOn) badges.push('<span class="pill warn">Light</span>');
  if (r.linkedCardTxnId) badges.push(`<span class="pill">${safeHtml(t('linked_badge'))}</span>`);
  if (r.paymentMethod === 'reward_points') badges.push(`<span class="pill warn">🎁 ${Number(r.pointsRedeemed || 0).toLocaleString('en-IN')} pts</span>`);
  if (r.paymentMethod === 'credit_card' && r.cardPaymentMode === 'UPI') badges.push('<span class="pill warn">RuPay UPI</span>');
  const payLabel = r.paymentMethod === 'credit_card'
    ? (c?.name || 'Credit card')
    : r.paymentMethod === 'reward_points'
      ? `${c?.name || 'Card'} · ${t('pay_reward_points')}`
      : (t('pay_' + r.paymentMethod, r.paymentMethod));
  return `<div class="list-item">
    <div class="list-main">
      <div class="list-title"><i class="veh-dot" style="background:${safeHtml(v?.color || '#14b8a6')}"></i>${safeHtml(v?.name || 'Vehicle')} · ${safeHtml(r.station || 'Fuel')} ${badges.join('')}</div>
      <div class="list-meta">${dateLabel(r.date)}${r.time ? ' ' + safeHtml(r.time) : ''} · ${safeHtml(payLabel)}${r.odometer ? ` · ${fmtNum(r.odometer, 0)} km` : ''}${r.litres ? ` · ${fmtNum(r.litres, 2)} ${safeHtml(r.fuelUnit || 'L')}` : ''}${!r.odometer && !r.litres ? ' · ' + safeHtml(t('legacy_note')) : ''}</div>
      ${r.notes ? `<div class="list-meta">${safeHtml(r.notes)}</div>` : ''}
    </div>
    <div class="list-right">
      <div class="list-amt">${fmtMoney(r.totalAmount)}</div>
      <div class="list-actions">
        ${r.receiptId ? `<button class="btn secondary small" data-receipt="${safeHtml(r.receiptId)}" title="View receipt">📎</button>` : ''}
        <button class="btn secondary small" data-edit-refill="${safeHtml(r.id)}">${safeHtml(t('edit'))}</button>
        <button class="btn danger small" data-del-refill="${safeHtml(r.id)}">${safeHtml(t('delete'))}</button>
      </div>
    </div>
  </div>`;
}

function cardTxnRowHTML(x) {
  const c = cardById(x.cardId);
  const v = x.vehicleId ? vehById(x.vehicleId) : null;
  const elig = isEligibleFuel(x, c);
  const kindBadge = x.kind === 'non_fuel'
    ? `<span class="pill muted">${safeHtml(t('non_fuel_badge'))}</span>`
    : x.kind === 'expense'
      ? `<span class="pill warn">${safeHtml(t('expense_badge'))}</span>`
      : `<span class="pill">${safeHtml(t('fuel_badge'))}</span>`;
  return `<div class="list-item">
    <div class="list-main">
      <div class="list-title">${safeHtml(x.description || x.merchant || x.station || 'Transaction')} ${kindBadge}${x.linkedFuelRefillId ? '<span class="pill ok">Synced</span>' : ''}${Number(x.amount) > 4000 && x.kind === 'fuel' ? '<span class="pill danger">&gt;₹4k</span>' : ''}</div>
      <div class="list-meta">${dateLabel(x.date)} · ${safeHtml(c?.name || 'Card')}${v ? ' · ' + safeHtml(v.name) : ''} · ${x.kind === 'fuel' ? (x.paymentMode === 'POS' ? (elig ? 'BPCL POS ✓' : 'POS') : x.paymentMode === 'UPI' ? 'RuPay UPI (excl.)' : x.paymentMode === 'OTHER' ? 'Other' : t('unverified_badge')) : safeHtml(x.category || 'Expense')}</div>
      ${x.notes ? `<div class="list-meta">${safeHtml(x.notes)}</div>` : ''}
    </div>
    <div class="list-right">
      <div class="list-amt">${fmtMoney(x.amount)}</div>
      <div class="list-actions">
        <button class="btn secondary small" data-edit-txn="${safeHtml(x.id)}">${safeHtml(t('edit'))}</button>
        <button class="btn danger small" data-del-txn="${safeHtml(x.id)}">${safeHtml(t('delete'))}</button>
      </div>
    </div>
  </div>`;
}

function wireListActions(root) {
  root.querySelectorAll('[data-edit-refill]').forEach(b => b.addEventListener('click', () => modals.openRefillModal(b.dataset.editRefill)));
  root.querySelectorAll('[data-del-refill]').forEach(b => b.addEventListener('click', () => {
    const r = state.fuelRefills.find(x => x.id === b.dataset.delRefill);
    if (!r) return;
    const isLinkedCard = Boolean(r.linkedCardTxnId);
    const isLinkedRed = Boolean(r.linkedRedemptionId);
    modals.confirmDelete({
      title: 'Delete fuel refill?',
      message: `Delete ${fmtMoney(r.totalAmount)} on ${dateLabel(r.date)}?${isLinkedCard ? ' This refill is linked to a credit-card transaction.' : isLinkedRed ? ` This refill redeemed ${Number(r.pointsRedeemed || 0).toLocaleString('en-IN')} reward points.` : ' Unrelated card transactions will never be affected.'}`,
      checkboxLabel: isLinkedCard
        ? 'Also delete the linked credit-card transaction'
        : isLinkedRed
          ? 'Also delete the linked points redemption (restores points to wallet)'
          : null,
      checkboxDefault: true,
      onConfirm: async (delLinked) => {
        await deleteFuelRefillAtomic(r.id, {
          deleteLinkedCardTxn: isLinkedCard ? delLinked : false,
          deleteLinkedRedemption: isLinkedRed ? delLinked : false,
        });
        await reloadAndRender();
        toast('Refill deleted');
      },
    });
  }));
  root.querySelectorAll('[data-edit-txn]').forEach(b => b.addEventListener('click', () => modals.openCardTxnModal(b.dataset.editTxn)));
  root.querySelectorAll('[data-del-txn]').forEach(b => b.addEventListener('click', () => {
    const x = state.cardTransactions.find(t => t.id === b.dataset.delTxn);
    if (!x) return;
    modals.confirmDelete({
      title: 'Delete card transaction?',
      message: `Delete ${fmtMoney(x.amount)} on ${dateLabel(x.date)}?`,
      checkboxLabel: x.linkedFuelRefillId ? 'Also delete the linked Fuel Log refill' : null,
      checkboxDefault: false,
      onConfirm: async (delLinked) => {
        await deleteCardTransactionAtomic(x.id, { deleteLinkedRefill: delLinked });
        await reloadAndRender();
        toast('Transaction deleted');
      },
    });
  }));
  root.querySelectorAll('[data-receipt]').forEach(b => b.addEventListener('click', () => modals.openReceiptModal(b.dataset.receipt)));
}

// ── 2. Vehicles ──────────────────────────────────────────────────────────────
function renderVehicles() {
  const el = $('view-vehicles');
  const list = state.vehicles.filter(v => vehFilter === 'all' ? true : vehFilter === 'archived' ? v.archived : !v.archived);
  el.innerHTML = `
    <div class="page-head">
      <div><h2>${safeHtml(t('nav_vehicles'))}</h2><p class="sub">${state.vehicles.filter(v => !v.archived).length} active · ${state.vehicles.filter(v => v.archived).length} archived</p></div>
      <div class="actions">
        <div class="tabs" id="vehTabs">
          <button class="${vehFilter === 'active' ? 'active' : ''}" data-vf="active">${safeHtml(t('active'))}</button>
          <button class="${vehFilter === 'archived' ? 'active' : ''}" data-vf="archived">${safeHtml(t('archived'))}</button>
          <button class="${vehFilter === 'all' ? 'active' : ''}" data-vf="all">${safeHtml(t('all'))}</button>
        </div>
        <button class="btn small" id="addVehBtn">＋ ${safeHtml(t('add_vehicle'))}</button>
      </div>
    </div>
    <div class="grid-2">
      ${list.map(v => {
        const st = computeVehicleStats(state.fuelRefills, v);
        const expSum = state.vehicleExpenses.filter(e => e.vehicleId === v.id).reduce((s, e) => s + Number(e.amount || 0), 0);
        return `<div class="panel">
          <div class="row">
            <div class="list-title" style="font-size:16px"><i class="veh-dot" style="background:${safeHtml(v.color)};width:12px;height:12px"></i>${safeHtml(v.name)} ${v.archived ? '<span class="pill muted">Archived</span>' : ''}</div>
            <span class="pill">${safeHtml(v.type)} · ${safeHtml(v.fuelType)}</span>
          </div>
          <div class="metric-strip">
            <div class="metric-box"><small>Avg mileage</small><strong>${st.avgMileage ? `${st.avgMileage.toFixed(1)} km/${st.unit}` : 'Insufficient'}</strong></div>
            <div class="metric-box"><small>Cost / km</small><strong>${st.costPerKm ? fmtMoney(st.costPerKm, 2) : '—'}</strong></div>
            <div class="metric-box"><small>Odometer</small><strong>${st.latestOdo ? fmtNum(st.latestOdo, 0) + ' km' : '—'}</strong></div>
          </div>
          <div class="metric-strip">
            <div class="metric-box"><small>Fuel spend</small><strong>${fmtMoney(st.totalSpend)}</strong></div>
            <div class="metric-box"><small>Other expenses</small><strong>${fmtMoney(expSum)}</strong></div>
            <div class="metric-box"><small>Monthly run</small><strong>${st.avgMonthlyKm ? fmtNum(st.avgMonthlyKm, 0) + ' km' : '—'}</strong></div>
          </div>
          <div class="sub" style="margin:6px 0 10px">
            Tank: ${v.tankCapacityL ? v.tankCapacityL + ' L' : '—'}${v.reserveL ? ` (reserve ${v.reserveL} L)` : ''}${v.cngCapacityKg ? ` · CNG ${v.cngCapacityKg} kg` : ''} · ${st.refillCount} refill(s)
          </div>
          <div class="actions">
            <button class="btn secondary small" data-edit-veh="${safeHtml(v.id)}">${safeHtml(t('edit'))}</button>
            <button class="btn secondary small" data-toggle-arch="${safeHtml(v.id)}">${v.archived ? t('unarchive') : t('archive')}</button>
            <button class="btn small" data-refill-veh="${safeHtml(v.id)}">＋ Refill</button>
          </div>
        </div>`;
      }).join('') || `<div class="panel empty">${safeHtml(t('no_data'))}</div>`}
    </div>
  `;
  el.querySelectorAll('#vehTabs button').forEach(b => b.addEventListener('click', () => { vehFilter = b.dataset.vf; renderVehicles(); }));
  el.querySelector('#addVehBtn').addEventListener('click', () => modals.openVehicleModal());
  el.querySelectorAll('[data-edit-veh]').forEach(b => b.addEventListener('click', () => modals.openVehicleModal(b.dataset.editVeh)));
  el.querySelectorAll('[data-toggle-arch]').forEach(b => b.addEventListener('click', async () => {
    const v = vehById(b.dataset.toggleArch);
    if (!v) return;
    v.archived = !v.archived;
    v.updatedAt = new Date().toISOString();
    await putOne('vehicles', v);
    await reloadAndRender();
    toast(v.archived ? 'Vehicle archived' : 'Vehicle restored');
  }));
  el.querySelectorAll('[data-refill-veh]').forEach(b => b.addEventListener('click', () => modals.openRefillModal(null, { vehicleId: b.dataset.refillVeh })));
}

// ── 3. Fuel Log (Refills + Vehicle Expenses) ─────────────────────────────────
function renderFuelLog() {
  const el = $('view-fuel');
  const matchP = (d) => {
    if (fuelPeriodFilter === 'MONTH') return d.startsWith(todayISO().slice(0, 7));
    if (fuelPeriodFilter === 'YEAR') return d.startsWith(todayISO().slice(0, 4));
    return true;
  };
  const refills = state.fuelRefills
    .filter(r => (fuelVehFilter === 'ALL' || r.vehicleId === fuelVehFilter) && matchP(r.date))
    .sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')));
  const expenses = state.vehicleExpenses
    .filter(x => (fuelVehFilter === 'ALL' || x.vehicleId === fuelVehFilter) && matchP(x.date))
    .sort((a, b) => b.date.localeCompare(a.date));

  const sumR = refills.reduce((s, r) => s + Number(r.totalAmount || 0), 0);
  const sumE = expenses.reduce((s, x) => s + Number(x.amount || 0), 0);

  el.innerHTML = `
    <div class="page-head">
      <div><h2>${safeHtml(t('nav_fuel'))}</h2><p class="sub">${fuelTab === 'refills' ? `${refills.length} refills · ${fmtMoney(sumR)}` : `${expenses.length} expenses · ${fmtMoney(sumE)}`}</p></div>
      <div class="actions">
        <div class="tabs" id="fuelTabs">
          <button class="${fuelTab === 'refills' ? 'active' : ''}" data-ft="refills">${safeHtml(t('tab_refills'))}</button>
          <button class="${fuelTab === 'expenses' ? 'active' : ''}" data-ft="expenses">${safeHtml(t('tab_expenses'))}</button>
        </div>
        <button class="btn small" id="fuelAddBtn">＋ ${fuelTab === 'refills' ? t('add_fuel') : t('add_expense')}</button>
      </div>
    </div>

    <div class="panel panel-tight">
      <div class="form-grid">
        <div class="field"><label>Vehicle</label><select id="flVeh"><option value="ALL">All vehicles</option>${state.vehicles.map(v => `<option value="${safeHtml(v.id)}" ${v.id === fuelVehFilter ? 'selected' : ''}>${safeHtml(v.name)}</option>`).join('')}</select></div>
        <div class="field"><label>Period</label><select id="flPeriod"><option value="ALL" ${fuelPeriodFilter === 'ALL' ? 'selected' : ''}>All time</option><option value="MONTH" ${fuelPeriodFilter === 'MONTH' ? 'selected' : ''}>This month</option><option value="YEAR" ${fuelPeriodFilter === 'YEAR' ? 'selected' : ''}>This year</option></select></div>
      </div>
    </div>

    <div class="panel">
      ${fuelTab === 'refills'
        ? (refills.length ? refills.map(refillRowHTML).join('') : `<div class="empty">${safeHtml(t('no_data'))}</div>`)
        : (expenses.length ? expenses.map(e => {
            const v = vehById(e.vehicleId);
            return `<div class="list-item">
              <div class="list-main">
                <div class="list-title"><i class="veh-dot" style="background:${safeHtml(v?.color || '#f59e0b')}"></i>${safeHtml(e.category)} · ${safeHtml(v?.name || 'Vehicle')} ${e.linkedCardTxnId ? '<span class="pill">Linked</span>' : ''}</div>
                <div class="list-meta">${dateLabel(e.date)}${e.odometer ? ` · ${fmtNum(e.odometer, 0)} km` : ''}${e.vendor ? ' · ' + safeHtml(e.vendor) : ''} · ${safeHtml(t('pay_' + e.paymentMethod, e.paymentMethod))}</div>
                ${e.notes ? `<div class="list-meta">${safeHtml(e.notes)}</div>` : ''}
              </div>
              <div class="list-right">
                <div class="list-amt">${fmtMoney(e.amount)}</div>
                <div class="list-actions">
                  ${e.receiptId ? `<button class="btn secondary small" data-receipt="${safeHtml(e.receiptId)}">📎</button>` : ''}
                  <button class="btn secondary small" data-edit-exp="${safeHtml(e.id)}">${safeHtml(t('edit'))}</button>
                  <button class="btn danger small" data-del-exp="${safeHtml(e.id)}">${safeHtml(t('delete'))}</button>
                </div>
              </div>
            </div>`;
          }).join('') : `<div class="empty">${safeHtml(t('no_data'))}</div>`)
      }
    </div>
  `;

  el.querySelectorAll('#fuelTabs button').forEach(b => b.addEventListener('click', () => { fuelTab = b.dataset.ft; renderFuelLog(); }));
  el.querySelector('#fuelAddBtn').addEventListener('click', () => fuelTab === 'refills' ? modals.openRefillModal() : modals.openExpenseModal());
  el.querySelector('#flVeh').addEventListener('change', e => { fuelVehFilter = e.target.value; renderFuelLog(); });
  el.querySelector('#flPeriod').addEventListener('change', e => { fuelPeriodFilter = e.target.value; renderFuelLog(); });
  el.querySelectorAll('[data-edit-exp]').forEach(b => b.addEventListener('click', () => modals.openExpenseModal(b.dataset.editExp)));
  el.querySelectorAll('[data-del-exp]').forEach(b => b.addEventListener('click', () => {
    const exp = state.vehicleExpenses.find(x => x.id === b.dataset.delExp);
    if (!exp) return;
    modals.confirmDelete({
      title: 'Delete vehicle expense?',
      message: `Delete ${exp.category} (${fmtMoney(exp.amount)}) on ${dateLabel(exp.date)}?`,
      checkboxLabel: exp.linkedCardTxnId ? 'Also delete linked credit-card transaction' : null,
      checkboxDefault: true,
      onConfirm: async (delLinked) => {
        await deleteExpenseAtomic(exp.id, { deleteLinkedCardTxn: delLinked });
        await reloadAndRender();
        toast('Expense deleted');
      },
    });
  }));
  wireListActions(el);
}

// ── 4. Credit Cards (Billing cycles, Rewards, Wallet & Statements) ───────────
function renderCards() {
  const el = $('view-cards');
  const cards = state.creditCards;
  let combinedBudget = 0, combinedSpend = 0, combinedCount = 0, combinedPlanned = 0;

  const cardsHtml = cards.map(card => {
    const rw = rewardStatsForCycle(state.cardTransactions, card);
    const pct = rw.budget ? Math.min(100, (rw.totalSpend / rw.budget) * 100) : 0;
    combinedBudget += rw.budget;
    combinedSpend += rw.totalSpend;
    combinedCount += rw.eligibleCount;
    combinedPlanned += rw.planned;
    const recentCycles = listRecentCycles(card, 3);

    return `<div class="panel">
      <div class="row">
        <div><b style="font-size:16px">${safeHtml(card.name)}</b><div class="sub">${safeHtml(card.type || 'Credit Card')} · Cycle: ${safeHtml(rw.bounds.label)} (stmt day ${card.statementDay || (card.cycleStartDay === 1 ? 28 : card.cycleStartDay - 1)})</div></div>
        <span class="pill ${rw.eligibleCount >= rw.planned ? 'warn' : ''}">${rw.eligibleCount}/${rw.planned} POS</span>
      </div>
      <div class="metric-strip">
        <div class="metric-box"><small>Cycle spend</small><strong>${fmtMoney(rw.totalSpend)}</strong></div>
        <div class="metric-box"><small>Eligible BPCL POS</small><strong>${fmtMoney(rw.eligibleSpend)}</strong></div>
        <div class="metric-box"><small>Budget left</small><strong>${fmtMoney(rw.budgetLeft)}</strong></div>
      </div>
      <div class="bar"><i class="${pct >= 100 ? 'over' : pct >= 80 ? 'warn' : ''}" style="width:${pct}%"></i></div>
      <div class="metric-strip">
        <div class="metric-box"><small>Est. points</small><strong>${rw.points.toLocaleString('en-IN')} / 2,500</strong></div>
        <div class="metric-box"><small>Point value</small><strong>${fmtMoney(rw.rewardValue)}</strong></div>
        <div class="metric-box"><small>Surcharge waiver</small><strong>${fmtMoney(rw.surcharge)} / ₹100</strong></div>
      </div>
      <div class="suggest-box">
        <div><small class="muted">Next optimised BPCL POS fill-up</small><br><strong class="num">${fmtMoney(rw.nextSuggested)}</strong> <span class="sub">(₹100 multiples, ≤ ₹4,000)</span></div>
        <button class="btn small" data-use-card="${safeHtml(card.id)}" data-use-amt="${rw.nextSuggested}">Use</button>
      </div>
      <hr class="sep">
      <b style="font-size:13px">Recent billing cycles &amp; payments</b>
      ${recentCycles.map(c => {
        const stmt = state.cardStatements.find(s => s.cardId === card.id && s.cycleStart === c.start);
        const cSpend = state.cardTransactions.filter(t => t.cardId === card.id && t.date >= c.start && t.date <= c.end).reduce((s, t) => s + Number(t.amount || 0), 0);
        const status = stmt?.status || (c.end < todayISO() ? 'generated' : 'open');
        const billed = stmt?.billedAmount != null ? stmt.billedAmount : cSpend;
        const paid = stmt?.paidAmount || 0;
        return `<div class="list-item" style="padding:8px 0">
          <div class="list-main">
            <div class="list-title" style="font-size:13px">${safeHtml(c.shortLabel)} <span class="pill ${status === 'paid' ? 'ok' : status === 'partial' ? 'warn' : 'muted'}">${status.toUpperCase()}</span></div>
            <div class="list-meta">Due ${shortDate(stmt?.dueDate || c.dueDate)} · Paid ${fmtMoney(paid)} / ${fmtMoney(billed)}</div>
          </div>
          <button class="btn secondary small" data-stmt-card="${safeHtml(card.id)}" data-stmt-start="${c.start}" data-stmt-spend="${cSpend}">Track</button>
        </div>`;
      }).join('')}
    </div>`;
  }).join('');

  const totalAvailPts = cards.reduce((s, c) => s + pointsWalletStats(state.cardTransactions, state.rewardRedemptions, c).balance, 0);
  const redemptionsSorted = [...state.rewardRedemptions].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const activeVehs = state.vehicles.filter(v => !v.archived);
  const firstVeh = activeVehs[0] || state.vehicles[0];
  const firstIsDual = firstVeh && (firstVeh.fuelType === 'Petrol + CNG' || Boolean(firstVeh.secondFuel));

  const rewardsHtml = `
    <div class="grid-2">
      ${cards.map(c => {
        const w = pointsWalletStats(state.cardTransactions, state.rewardRedemptions, c);
        const cy = rewardStatsForCycle(state.cardTransactions, c);
        const ptPct = Math.min(100, (cy.points / REWARD_RULES.pointsCap) * 100);
        const surPct = Math.min(100, (cy.surcharge / REWARD_RULES.surchargeCycleCap) * 100);
        return `<div class="panel">
          <div class="row">
            <div><b style="font-size:16px">${safeHtml(c.name)}</b><div class="sub">${safeHtml(cy.bounds.label)}</div></div>
            <span class="pill">${fmtMoney(w.value)}</span>
          </div>
          <div style="font-size:26px;font-weight:760;margin:8px 0 2px" class="num">${w.balance.toLocaleString('en-IN')} <span class="sub" style="font-size:13px">pts available</span></div>
          <div class="sub">Opening ${w.opening.toLocaleString('en-IN')} + Earned ${w.earned.toLocaleString('en-IN')} − Redeemed ${w.redeemed.toLocaleString('en-IN')}</div>
          <div class="metric-strip" style="margin-top:12px">
            <div class="metric-box"><small>Cycle points</small><strong>${cy.points.toLocaleString('en-IN')} / 2,500</strong></div>
            <div class="metric-box"><small>Cycle waiver</small><strong>${fmtMoney(cy.surcharge)} / ₹100</strong></div>
            <div class="metric-box"><small>Eligible POS</small><strong>${fmtMoney(cy.eligibleSpend)}</strong></div>
          </div>
          <div class="sub" style="margin-top:6px">Points cap (${Math.round(ptPct)}%)</div>
          <div class="bar" style="margin:4px 0 8px"><i class="${ptPct >= 100 ? 'warn' : ''}" style="width:${ptPct}%"></i></div>
          <div class="sub">Surcharge waiver cap (${Math.round(surPct)}%)</div>
          <div class="bar" style="margin:4px 0 10px"><i style="width:${surPct}%;background:var(--amber)"></i></div>
          <button class="btn full small" style="margin-bottom:10px" data-redeem-card="${safeHtml(c.id)}">🎁 Redeem points for fuel (${safeHtml(c.name)})</button>
          <div class="row" style="gap:8px;align-items:flex-end">
            <div class="field" style="flex:1;margin:0"><label>Opening points balance</label><input type="number" min="0" step="1" data-open-pts="${safeHtml(c.id)}" value="${w.opening}"></div>
            <button class="btn secondary small" data-save-open="${safeHtml(c.id)}" style="min-height:44px">Update</button>
          </div>
        </div>`;
      }).join('')}
    </div>

    <div class="panel">
      <div class="sec-title" style="margin-top:0"><h3>Record points redeemed for fuel</h3><span class="sub">1 pt ≈ ₹0.25 · adds ₹0 to card bill</span></div>
      <form id="redeemForm" class="form-grid" style="margin-top:8px">
        <div class="field"><label>Redeem from credit card</label><select id="rdCard">${cards.map(c => `<option value="${safeHtml(c.id)}">${safeHtml(c.name)}</option>`).join('')}</select><div class="hint-inline" id="rdAvail"></div></div>
        <div class="field"><label>Points redeemed</label><input id="rdPts" type="number" min="1" step="1" inputmode="numeric" required placeholder="e.g. 500"></div>
        <div class="field"><label>Fuel value (₹, auto from pts)</label><input id="rdVal" type="number" min="0" step="0.25" placeholder="e.g. 125"></div>
        <div class="field"><label>Date</label><input id="rdDate" type="date" required value="${todayISO()}"></div>
        <div class="field field-span-2">
          <label class="check-chip" style="width:100%"><input type="checkbox" id="rdLogFuel" checked><span>Also log fuel poured into vehicle (tracks litres, odometer &amp; mileage)</span></label>
        </div>
        <div class="field rd-fuel-opt"><label>Vehicle</label><select id="rdVeh">${activeVehs.map(v => `<option value="${safeHtml(v.id)}">${safeHtml(v.name)} (${safeHtml(v.fuelType)})</option>`).join('')}</select></div>
        <div class="field rd-fuel-opt ${firstIsDual ? '' : 'hidden'}" id="rdFuelSubWrap"><label>Fuel</label><select id="rdFuelSub"><option value="Petrol">Petrol (L)</option><option value="CNG">CNG (kg)</option></select></div>
        <div class="field rd-fuel-opt"><label>Time (optional)</label><input id="rdTime" type="time"></div>
        <div class="field rd-fuel-opt"><label id="rdQtyLabel">Quantity (${firstVeh?.fuelType === 'CNG' ? 'kg' : 'L'})</label><input id="rdLitres" type="number" step="0.001" min="0" inputmode="decimal" placeholder="Optional"></div>
        <div class="field rd-fuel-opt"><label>Price per unit (₹)</label><input id="rdPrice" type="number" step="0.01" min="0" inputmode="decimal" placeholder="Auto-calculated"></div>
        <div class="field rd-fuel-opt"><label>Odometer (km)</label><input id="rdOdo" type="number" step="0.1" min="0" inputmode="decimal" placeholder="Current reading"></div>
        <div class="field rd-fuel-opt"><label>Fuel station</label><input id="rdStation" value="BPCL" placeholder="BPCL"></div>
        <div class="field rd-fuel-opt"><label>Location (optional)</label><input id="rdLoc" placeholder="City / highway"></div>
        <div class="field field-span-2 rd-fuel-opt">
          <div class="check-row">
            <label class="check-chip"><input type="checkbox" id="rdFull"> Full tank</label>
            <label class="check-chip"><input type="checkbox" id="rdLight"> Fuel light was on</label>
            <label class="check-chip"><input type="checkbox" id="rdMissed"> Missed a previous fill-up</label>
          </div>
        </div>
        <div class="field field-span-2 rd-fuel-opt"><label>Notes (optional)</label><textarea id="rdNotes" placeholder="Extra details..."></textarea></div>
        <div class="field field-span-2 rd-fuel-opt"><label>Receipt photo (optional, compressed locally)</label><input id="rdReceipt" type="file" accept="image/*" capture="environment"></div>
        <div class="field field-span-2"><button class="btn full" type="submit">Redeem points &amp; save</button></div>
      </form>
      <p class="sub" style="margin-top:8px">Redeemed fuel is included in vehicle mileage and volume stats without inflating your credit-card statement or earning new points.</p>
    </div>

    <div class="panel">
      <div class="sec-title" style="margin-top:0"><h3>Redemption history</h3><span class="sub">${redemptionsSorted.length} record(s)</span></div>
      ${redemptionsSorted.length ? redemptionsSorted.map(rd => {
        const c = cardById(rd.cardId);
        const linked = rd.linkedFuelRefillId ? state.fuelRefills.find(r => r.id === rd.linkedFuelRefillId) : null;
        const v = linked ? vehById(linked.vehicleId) : (rd.vehicleId ? vehById(rd.vehicleId) : null);
        return `<div class="list-item">
          <div class="list-main">
            <div class="list-title">${safeHtml(c?.name || 'Card')} · ${Number(rd.points).toLocaleString('en-IN')} pts ${linked ? '<span class="pill ok">Fuel logged</span>' : ''}</div>
            <div class="list-meta">${dateLabel(rd.date)}${rd.value ? ` · Value: ${fmtMoney(rd.value, 2)}` : ''}${v ? ` · ${safeHtml(v.name)}` : ''}${linked?.litres ? ` · ${fmtNum(linked.litres, 2)} ${safeHtml(linked.fuelUnit || 'L')}` : ''}${linked?.odometer ? ` · ${fmtNum(linked.odometer, 0)} km` : ''}</div>
          </div>
          <div class="list-actions">
            ${linked ? `<button class="btn secondary small" data-edit-refill="${safeHtml(linked.id)}">${safeHtml(t('edit'))}</button>` : ''}
            <button class="btn danger small" data-del-red="${safeHtml(rd.id)}">${safeHtml(t('delete'))}</button>
          </div>
        </div>`;
      }).join('') : '<div class="empty">No redemptions recorded yet.</div>'}
    </div>
  `;

  el.innerHTML = `
    <div class="page-head">
      <div>
        <h2>${cardsTab === 'rewards' ? `🎁 ${safeHtml(t('nav_rewards'))}` : safeHtml(t('nav_cards'))}</h2>
        <p class="sub">${cardsTab === 'rewards'
          ? `Total available: ${totalAvailPts.toLocaleString('en-IN')} pts (${fmtMoney(totalAvailPts * REWARD_RULES.pointValue)})`
          : `Combined cycle spend: ${fmtMoney(combinedSpend)} / ${fmtMoney(combinedBudget)} · ${combinedCount}/${combinedPlanned} eligible POS`}</p>
      </div>
      <div class="actions">
        <div class="tabs" id="cardsSubTabs">
          <button class="${cardsTab === 'cycles' ? 'active' : ''}" data-ct="cycles">${safeHtml(t('tab_cards_cycles'))}</button>
          <button class="${cardsTab === 'rewards' ? 'active' : ''}" data-ct="rewards">🎁 ${safeHtml(t('tab_rewards_points'))}</button>
        </div>
        ${cardsTab === 'cycles' ? `<button class="btn secondary small" id="addCardTxnBtn">＋ ${safeHtml(t('add_card_txn'))}</button>` : ''}
        <button class="btn small" data-action="open-refill">＋ ${safeHtml(t('add_fuel'))}</button>
      </div>
    </div>
    ${cardsTab === 'cycles' ? `<div class="grid-2">${cardsHtml}</div>` : rewardsHtml}
  `;

  el.querySelectorAll('#cardsSubTabs button').forEach(b => b.addEventListener('click', () => {
    cardsTab = b.dataset.ct;
    document.querySelectorAll('#sidebarNav button[data-nav]').forEach(nb => {
      nb.classList.toggle('active', nb.dataset.nav === (cardsTab === 'rewards' ? 'rewards' : 'cards'));
    });
    renderCards();
  }));
  el.querySelector('#addCardTxnBtn')?.addEventListener('click', () => modals.openCardTxnModal());
  el.querySelectorAll('[data-use-card]').forEach(b => b.addEventListener('click', () => {
    modals.openRefillModal(null, { paymentMethod: 'credit_card', cardId: b.dataset.useCard, amount: Number(b.dataset.useAmt) || '' });
  }));
  el.querySelectorAll('[data-redeem-card]').forEach(b => b.addEventListener('click', () => {
    modals.openRefillModal(null, { paymentMethod: 'reward_points', cardId: b.dataset.redeemCard });
  }));
  el.querySelectorAll('[data-stmt-card]').forEach(b => b.addEventListener('click', () => {
    const card = cardById(b.dataset.stmtCard);
    if (card) modals.openStatementModal(card, b.dataset.stmtStart, Number(b.dataset.stmtSpend) || 0);
  }));
  el.querySelectorAll('[data-save-open]').forEach(b => b.addEventListener('click', async () => {
    const card = cardById(b.dataset.saveOpen);
    const input = el.querySelector(`[data-open-pts="${b.dataset.saveOpen}"]`);
    if (!card || !input) return;
    card.openingPoints = Math.max(0, Math.floor(Number(input.value) || 0));
    card.updatedAt = new Date().toISOString();
    await putOne('creditCards', card);
    await reloadAndRender();
    toast('Opening points updated');
  }));

  // Wire full inline Redeem + Fuel form
  const rdCardEl = el.querySelector('#rdCard');
  const rdAvailEl = el.querySelector('#rdAvail');
  const rdPtsEl = el.querySelector('#rdPts');
  const rdValEl = el.querySelector('#rdVal');
  const rdLitresEl = el.querySelector('#rdLitres');
  const rdPriceEl = el.querySelector('#rdPrice');
  const rdLogFuelEl = el.querySelector('#rdLogFuel');
  const rdVehEl = el.querySelector('#rdVeh');
  const rdFuelSubEl = el.querySelector('#rdFuelSub');
  const rdFuelSubWrap = el.querySelector('#rdFuelSubWrap');
  const rdQtyLabel = el.querySelector('#rdQtyLabel');

  function syncRdCardAvail() {
    if (!rdCardEl || !rdAvailEl) return;
    const c = cardById(rdCardEl.value);
    if (!c) return;
    const w = pointsWalletStats(state.cardTransactions, state.rewardRedemptions, c);
    rdAvailEl.textContent = `Available: ${w.balance.toLocaleString('en-IN')} pts (≈ ${fmtMoney(w.value, 2)})`;
  }
  function syncRdFuelToggle() {
    if (!rdLogFuelEl) return;
    const show = rdLogFuelEl.checked;
    el.querySelectorAll('.rd-fuel-opt').forEach(node => {
      if (node.id === 'rdFuelSubWrap') {
        const v = vehById(rdVehEl?.value);
        const isDual = v && (v.fuelType === 'Petrol + CNG' || Boolean(v.secondFuel));
        node.classList.toggle('hidden', !show || !isDual);
      } else {
        node.classList.toggle('hidden', !show);
      }
    });
  }
  function syncRdVehUnit() {
    if (!rdVehEl || !rdQtyLabel) return;
    const v = vehById(rdVehEl.value);
    const isDual = v && (v.fuelType === 'Petrol + CNG' || Boolean(v.secondFuel));
    rdFuelSubWrap?.classList.toggle('hidden', !rdLogFuelEl?.checked || !isDual);
    const unit = isDual ? (rdFuelSubEl?.value === 'CNG' ? 'kg' : 'L') : (v?.fuelType === 'CNG' ? 'kg' : 'L');
    rdQtyLabel.textContent = `Quantity (${unit})`;
  }
  function recalcRdFuel() {
    const a = Number(rdValEl?.value), q = Number(rdLitresEl?.value), p = Number(rdPriceEl?.value);
    if (a > 0 && q > 0) rdPriceEl.value = (a / q).toFixed(2);
    else if (a > 0 && p > 0 && !rdLitresEl.value) rdLitresEl.value = (a / p).toFixed(3);
  }
  rdCardEl?.addEventListener('change', syncRdCardAvail);
  rdLogFuelEl?.addEventListener('change', syncRdFuelToggle);
  rdVehEl?.addEventListener('change', syncRdVehUnit);
  rdFuelSubEl?.addEventListener('change', syncRdVehUnit);
  rdPtsEl?.addEventListener('input', () => {
    const pts = Math.floor(Number(rdPtsEl.value) || 0);
    if (pts > 0) { rdValEl.value = (pts * REWARD_RULES.pointValue).toFixed(2); recalcRdFuel(); }
  });
  rdValEl?.addEventListener('input', recalcRdFuel);
  rdLitresEl?.addEventListener('input', () => {
    const a = Number(rdValEl.value), q = Number(rdLitresEl.value);
    if (a > 0 && q > 0) rdPriceEl.value = (a / q).toFixed(2);
  });
  rdPriceEl?.addEventListener('input', () => {
    const a = Number(rdValEl.value), p = Number(rdPriceEl.value);
    if (a > 0 && p > 0) rdLitresEl.value = (a / p).toFixed(3);
  });
  syncRdCardAvail();

  el.querySelector('#redeemForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const cardId = rdCardEl.value;
    const pts = Math.floor(Number(rdPtsEl.value) || 0);
    const card = cardById(cardId);
    const wallet = pointsWalletStats(state.cardTransactions, state.rewardRedemptions, card);
    if (pts < 1 || pts > wallet.balance) { toast(`Only ${wallet.balance.toLocaleString('en-IN')} points available`); return; }
    const val = Number(rdValEl.value) || (pts * REWARD_RULES.pointValue);
    const date = el.querySelector('#rdDate').value || todayISO();

    if (rdLogFuelEl.checked && rdVehEl.value) {
      const v = vehById(rdVehEl.value);
      const isDual = v && (v.fuelType === 'Petrol + CNG' || Boolean(v.secondFuel));
      const fuelSubtype = isDual ? rdFuelSubEl.value : (v?.fuelType === 'Diesel' ? 'Diesel' : v?.fuelType === 'CNG' ? 'CNG' : 'Petrol');
      let receiptId = null;
      const file = el.querySelector('#rdReceipt').files?.[0];
      if (file) {
        const saved = await compressAndSaveReceipt(file);
        if (saved) receiptId = saved.id;
      }
      await saveFuelRefillAtomic({
        vehicleId: rdVehEl.value,
        date,
        time: el.querySelector('#rdTime').value,
        totalAmount: val,
        litres: rdLitresEl.value === '' ? null : Number(rdLitresEl.value),
        pricePerLitre: rdPriceEl.value === '' ? null : Number(rdPriceEl.value),
        odometer: el.querySelector('#rdOdo').value === '' ? null : Number(el.querySelector('#rdOdo').value),
        fuelSubtype,
        fuelUnit: fuelSubtype === 'CNG' ? 'kg' : 'L',
        isTankFull: el.querySelector('#rdFull').checked,
        isFuelLightOn: el.querySelector('#rdLight').checked,
        missedBefore: el.querySelector('#rdMissed').checked,
        station: el.querySelector('#rdStation').value.trim() || 'BPCL',
        location: el.querySelector('#rdLoc').value.trim(),
        paymentMethod: 'reward_points',
        cardId,
        pointsRedeemed: pts,
        notes: el.querySelector('#rdNotes').value.trim(),
        receiptId,
      });
      await reloadAndRender();
      toast(`Redeemed ${pts.toLocaleString('en-IN')} pts & logged fuel refill`);
    } else {
      await putOne('rewardRedemptions', {
        id: uid('red'),
        cardId,
        points: pts,
        date,
        value: val,
      });
      await reloadAndRender();
      toast('Redemption saved');
    }
  });
  el.querySelectorAll('[data-del-red]').forEach(b => b.addEventListener('click', () => {
    const rd = state.rewardRedemptions.find(x => x.id === b.dataset.delRed);
    if (!rd) return;
    modals.confirmDelete({
      title: 'Delete points redemption?',
      message: `Delete ${Number(rd.points).toLocaleString('en-IN')} pts redemption on ${dateLabel(rd.date)}? Points will be restored to the card's wallet.`,
      checkboxLabel: rd.linkedFuelRefillId ? 'Also delete the linked Fuel Log refill' : null,
      checkboxDefault: true,
      onConfirm: async (delRefill) => {
        await deleteRedemptionAtomic(rd.id, { deleteLinkedRefill: Boolean(rd.linkedFuelRefillId && delRefill) });
        await reloadAndRender();
        toast('Redemption deleted & points restored');
      },
    });
  }));
  wireListActions(el);
}

// ── 5. Transactions (Unified Credit-Card Ledger) ─────────────────────────────
function renderTransactions() {
  const el = $('view-transactions');
  const list = state.cardTransactions.filter(x => {
    const owner = cardById(x.cardId);
    const c = cycleBounds(new Date(), Number(owner?.cycleStartDay) || 12);
    if (txnFilters.card !== 'ALL' && x.cardId !== txnFilters.card) return false;
    if (txnFilters.vehicle !== 'ALL' && x.vehicleId !== txnFilters.vehicle) return false;
    if (txnFilters.kind !== 'ALL' && (x.kind || 'fuel') !== txnFilters.kind) return false;
    if (txnFilters.period === 'CYCLE' && (x.date < c.start || x.date > c.end)) return false;
    if (txnFilters.period === 'MONTH' && txnFilters.month && !x.date.startsWith(txnFilters.month)) return false;
    if (txnFilters.period === 'RANGE') {
      if (txnFilters.from && x.date < txnFilters.from) return false;
      if (txnFilters.to && x.date > txnFilters.to) return false;
    }
    return true;
  }).sort((a, b) => b.date.localeCompare(a.date));
  const total = list.reduce((s, x) => s + Number(x.amount || 0), 0);

  el.innerHTML = `
    <div class="page-head">
      <div><h2>${safeHtml(t('nav_transactions'))}</h2><p class="sub">${list.length} transaction(s) · ${fmtMoney(total)}</p></div>
      <button class="btn small" id="txnAddBtn">＋ ${safeHtml(t('add_card_txn'))}</button>
    </div>
    <div class="panel panel-tight">
      <div class="form-grid">
        <div class="field"><label>Card</label><select id="tfCard"><option value="ALL">All cards</option>${state.creditCards.map(c => `<option value="${safeHtml(c.id)}" ${txnFilters.card === c.id ? 'selected' : ''}>${safeHtml(c.name)}</option>`).join('')}</select></div>
        <div class="field"><label>Type</label><select id="tfKind"><option value="ALL" ${txnFilters.kind === 'ALL' ? 'selected' : ''}>All types</option><option value="fuel" ${txnFilters.kind === 'fuel' ? 'selected' : ''}>Fuel only</option><option value="non_fuel" ${txnFilters.kind === 'non_fuel' ? 'selected' : ''}>Non-fuel only</option><option value="expense" ${txnFilters.kind === 'expense' ? 'selected' : ''}>Vehicle expenses</option></select></div>
        <div class="field"><label>Vehicle</label><select id="tfVeh"><option value="ALL">All vehicles</option>${state.vehicles.map(v => `<option value="${safeHtml(v.id)}" ${txnFilters.vehicle === v.id ? 'selected' : ''}>${safeHtml(v.name)}</option>`).join('')}</select></div>
        <div class="field"><label>Period</label><select id="tfPeriod"><option value="ALL" ${txnFilters.period === 'ALL' ? 'selected' : ''}>All time</option><option value="CYCLE" ${txnFilters.period === 'CYCLE' ? 'selected' : ''}>Current billing cycle</option><option value="MONTH" ${txnFilters.period === 'MONTH' ? 'selected' : ''}>Calendar month</option><option value="RANGE" ${txnFilters.period === 'RANGE' ? 'selected' : ''}>Date range</option></select></div>
        ${txnFilters.period === 'MONTH' ? `<div class="field"><label>Month</label><input id="tfMonth" type="month" value="${txnFilters.month}"></div>` : ''}
        ${txnFilters.period === 'RANGE' ? `<div class="field"><label>From</label><input id="tfFrom" type="date" value="${txnFilters.from}"></div><div class="field"><label>To</label><input id="tfTo" type="date" value="${txnFilters.to}"></div>` : ''}
      </div>
    </div>
    <div class="panel">
      ${list.length ? list.map(cardTxnRowHTML).join('') : `<div class="empty">${safeHtml(t('no_data'))}</div>`}
    </div>
  `;

  el.querySelector('#txnAddBtn').addEventListener('click', () => modals.openCardTxnModal());
  el.querySelector('#tfCard').addEventListener('change', e => { txnFilters.card = e.target.value; renderTransactions(); });
  el.querySelector('#tfKind').addEventListener('change', e => { txnFilters.kind = e.target.value; renderTransactions(); });
  el.querySelector('#tfVeh').addEventListener('change', e => { txnFilters.vehicle = e.target.value; renderTransactions(); });
  el.querySelector('#tfPeriod').addEventListener('change', e => { txnFilters.period = e.target.value; renderTransactions(); });
  el.querySelector('#tfMonth')?.addEventListener('change', e => { txnFilters.month = e.target.value; renderTransactions(); });
  el.querySelector('#tfFrom')?.addEventListener('change', e => { txnFilters.from = e.target.value; renderTransactions(); });
  el.querySelector('#tfTo')?.addEventListener('change', e => { txnFilters.to = e.target.value; renderTransactions(); });
  wireListActions(el);
}

// ── 6. Reports (All 8 Reports + CSV Exports + Printable View) ────────────────
function renderReports() {
  const el = $('view-reports');
  const inRange = d => (!reportRange.from || d >= reportRange.from) && (!reportRange.to || d <= reportRange.to);
  const refills = state.fuelRefills.filter(r => inRange(r.date) && (reportRange.vehicle === 'ALL' || r.vehicleId === reportRange.vehicle));
  const expenses = state.vehicleExpenses.filter(e => inRange(e.date) && (reportRange.vehicle === 'ALL' || e.vehicleId === reportRange.vehicle));
  const cardTxns = state.cardTransactions.filter(x => inRange(x.date));

  const fuelTotal = refills.reduce((s, r) => s + Number(r.totalAmount || 0), 0);
  const expTotal = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
  const cardNonFuel = cardTxns.filter(x => x.kind === 'non_fuel').reduce((s, x) => s + Number(x.amount || 0), 0);
  const rwSum = rewardSummaryForRange(state.cardTransactions, state.creditCards, reportRange.from, reportRange.to);

  // Last 6 months fuel spend chart
  const now = new Date();
  const monthPts = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = iso(d).slice(0, 7);
    const val = state.fuelRefills
      .filter(r => r.date.startsWith(key) && (reportRange.vehicle === 'ALL' || r.vehicleId === reportRange.vehicle))
      .reduce((s, r) => s + Number(r.totalAmount || 0), 0);
    monthPts.push({ label: d.toLocaleDateString('en-IN', { month: 'short' }), value: val });
  }

  let bodyHtml = '';
  if (reportTab === 'overview') {
    const vehItems = state.vehicles.map(v => ({ label: v.name, color: v.color, value: refills.filter(r => r.vehicleId === v.id).reduce((s, r) => s + Number(r.totalAmount || 0), 0) })).filter(x => x.value > 0);
    const cardItems = state.creditCards.map(c => ({ label: c.name, value: cardTxns.filter(x => x.cardId === c.id).reduce((s, x) => s + Number(x.amount || 0), 0) }));
    const catMap = {};
    expenses.forEach(e => { catMap[e.category] = (catMap[e.category] || 0) + Number(e.amount || 0); });
    const expItems = Object.entries(catMap).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);

    bodyHtml = `
      <div class="grid-3">
        <div class="kpi"><span class="kpi-label">Combined fuel + vehicle spend</span><strong class="kpi-val">${fmtMoney(fuelTotal + expTotal)}</strong><span class="kpi-sub">Fuel ${fmtMoney(fuelTotal)} · Expenses ${fmtMoney(expTotal)}</span></div>
        <div class="kpi"><span class="kpi-label">Eligible BPCL POS spend</span><strong class="kpi-val">${fmtMoney(rwSum.eligibleSpend)}</strong><span class="kpi-sub">Per-card, per-cycle caps applied</span></div>
        <div class="kpi"><span class="kpi-label">Est. rewards + waiver</span><strong class="kpi-val">${fmtMoney(rwSum.totalValue + rwSum.totalSurcharge)}</strong><span class="kpi-sub">${rwSum.totalPoints.toLocaleString('en-IN')} pts + ${fmtMoney(rwSum.totalSurcharge)} waiver</span></div>
      </div>
      <div class="grid-2" style="margin-top:12px">
        <div class="panel"><b>Vehicle-wise fuel report</b>${renderBarList(vehItems, { total: fuelTotal || 1 })}</div>
        <div class="panel"><b>Credit-card-wise report</b>${renderBarList(cardItems, { total: cardTxns.reduce((s, x) => s + Number(x.amount || 0), 0) || 1, color: 'var(--amber)' })}</div>
      </div>
      <div class="grid-2">
        <div class="panel"><b>Monthly fuel report (last 6 months)</b><div class="chart-box">${renderColumnChartSVG(monthPts, { formatVal: v => v >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(Math.round(v)) })}</div></div>
        <div class="panel"><b>Vehicle expense report</b>${renderBarList(expItems, { total: expTotal || 1, color: 'var(--red)', emptyText: 'No expenses in range' })}</div>
      </div>
      <div class="panel">
        <b>Combined expenditure summary</b>
        <div class="table-wrap"><table class="data-tbl">
          <thead><tr><th>Category</th><th class="num">Amount</th></tr></thead>
          <tbody>
            <tr><td>Fuel refills (${refills.length})</td><td class="num">${fmtMoney(fuelTotal)}</td></tr>
            <tr><td>Vehicle expenses (${expenses.length})</td><td class="num">${fmtMoney(expTotal)}</td></tr>
            <tr><td>Non-fuel credit card spends</td><td class="num">${fmtMoney(cardNonFuel)}</td></tr>
            <tr><td><b>Total tracked outflow</b></td><td class="num"><b>${fmtMoney(fuelTotal + expTotal + cardNonFuel)}</b></td></tr>
          </tbody>
        </table></div>
      </div>
    `;
  } else if (reportTab === 'mileage') {
    bodyHtml = state.vehicles.filter(v => reportRange.vehicle === 'ALL' || v.id === reportRange.vehicle).map(v => {
      const st = computeVehicleStats(state.fuelRefills, v, { fromDate: reportRange.from, toDate: reportRange.to });
      return `<div class="panel">
        <div class="row"><div class="list-title"><i class="veh-dot" style="background:${safeHtml(v.color)}"></i>${safeHtml(v.name)}</div><span class="pill">${st.avgMileage ? `${st.avgMileage.toFixed(1)} km/${st.unit}` : t('insufficient_data')}</span></div>
        <div class="metric-strip">
          <div class="metric-box"><small>Best</small><strong>${st.bestMileage ? st.bestMileage.toFixed(1) : '—'}</strong></div>
          <div class="metric-box"><small>Worst</small><strong>${st.worstMileage ? st.worstMileage.toFixed(1) : '—'}</strong></div>
          <div class="metric-box"><small>Cost / km</small><strong>${st.costPerKm ? fmtMoney(st.costPerKm, 2) : '—'}</strong></div>
        </div>
        ${st.segments.length ? `<div class="table-wrap"><table class="data-tbl">
          <thead><tr><th>Period</th><th>Method</th><th class="num">Distance</th><th class="num">Fuel</th><th class="num">Mileage</th></tr></thead>
          <tbody>${st.segments.map(s => `<tr><td>${shortDate(s.startDate)} → ${shortDate(s.endDate)}</td><td>${s.method === 'tank_full' ? 'Full tank' : 'Fuel light'}</td><td class="num">${fmtNum(s.distance, 0)} km</td><td class="num">${fmtNum(s.litres, 2)} ${st.unit}</td><td class="num"><b>${s.kmpl.toFixed(2)}</b></td></tr>`).join('')}</tbody>
        </table></div>` : `<div class="sub">${safeHtml(t('insufficient_data'))} — add at least 2 full-tank or 2 low-fuel-light refills with odometer &amp; litres.</div>`}
      </div>`;
    }).join('');
  } else if (reportTab === 'cycles') {
    bodyHtml = state.creditCards.map(c => {
      const cycles = listRecentCycles(c, 6);
      return `<div class="panel">
        <b>${safeHtml(c.name)} — Billing-cycle report</b>
        <div class="table-wrap"><table class="data-tbl">
          <thead><tr><th>Cycle</th><th class="num">Spend</th><th class="num">Eligible POS</th><th class="num">Points</th><th class="num">Waiver</th></tr></thead>
          <tbody>${cycles.map(cy => {
            const st = rewardStatsForCycle(state.cardTransactions, c, cy.start);
            return `<tr><td>${safeHtml(cy.label)}</td><td class="num">${fmtMoney(st.totalSpend)}</td><td class="num">${fmtMoney(st.eligibleSpend)}</td><td class="num">${st.points.toLocaleString('en-IN')}</td><td class="num">${fmtMoney(st.surcharge)}</td></tr>`;
          }).join('')}</tbody>
        </table></div>
      </div>`;
    }).join('');
  } else if (reportTab === 'prices') {
    const pts = refills
      .filter(r => Number(r.pricePerLitre) > 0)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(r => ({ label: shortDate(r.date), value: Number(r.pricePerLitre) }));
    bodyHtml = `<div class="panel">
      <b>Fuel price history (₹ / unit)</b>
      <div class="chart-box">${renderLineChartSVG(pts, { unit: '₹', formatVal: v => v.toFixed(2) })}</div>
    </div>`;
  }

  el.innerHTML = `
    <div class="page-head">
      <div><h2>${safeHtml(t('nav_reports'))}</h2><p class="sub">${dateLabel(reportRange.from)} → ${dateLabel(reportRange.to)}</p></div>
      <div class="actions no-print">
        <button class="btn secondary small" id="repPrintBtn">🖨 ${safeHtml(t('print_report'))}</button>
        <button class="btn secondary small" id="repCsvBtn">⬇ ${safeHtml(t('export_csv'))}</button>
      </div>
    </div>
    <div class="panel panel-tight no-print">
      <div class="form-grid">
        <div class="field"><label>From</label><input type="date" id="rpFrom" value="${reportRange.from}"></div>
        <div class="field"><label>To</label><input type="date" id="rpTo" value="${reportRange.to}"></div>
        <div class="field"><label>Vehicle</label><select id="rpVeh"><option value="ALL">All vehicles</option>${state.vehicles.map(v => `<option value="${safeHtml(v.id)}" ${reportRange.vehicle === v.id ? 'selected' : ''}>${safeHtml(v.name)}</option>`).join('')}</select></div>
        <div class="field"><label>Quick range</label><div class="actions"><button class="btn secondary small" data-rp="month">Month</button><button class="btn secondary small" data-rp="year">Year</button><button class="btn secondary small" data-rp="6m">6M</button><button class="btn secondary small" data-rp="all">All</button></div></div>
      </div>
      <div class="tabs" id="repTabs" style="margin-top:10px">
        <button class="${reportTab === 'overview' ? 'active' : ''}" data-rt="overview">Summary</button>
        <button class="${reportTab === 'mileage' ? 'active' : ''}" data-rt="mileage">Mileage</button>
        <button class="${reportTab === 'cycles' ? 'active' : ''}" data-rt="cycles">Billing cycles</button>
        <button class="${reportTab === 'prices' ? 'active' : ''}" data-rt="prices">Fuel prices</button>
      </div>
    </div>
    ${bodyHtml}
  `;

  el.querySelector('#rpFrom').addEventListener('change', e => { reportRange.from = e.target.value; renderReports(); });
  el.querySelector('#rpTo').addEventListener('change', e => { reportRange.to = e.target.value; renderReports(); });
  el.querySelector('#rpVeh').addEventListener('change', e => { reportRange.vehicle = e.target.value; renderReports(); });
  el.querySelectorAll('[data-rp]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.rp;
    const tdy = todayISO();
    if (k === 'month') { reportRange.from = tdy.slice(0, 7) + '-01'; reportRange.to = tdy; }
    else if (k === 'year') { reportRange.from = tdy.slice(0, 4) + '-01-01'; reportRange.to = tdy; }
    else if (k === '6m') { const d = new Date(); d.setMonth(d.getMonth() - 5); d.setDate(1); reportRange.from = iso(d); reportRange.to = tdy; }
    else { reportRange.from = ''; reportRange.to = ''; }
    renderReports();
  }));
  el.querySelectorAll('#repTabs button').forEach(b => b.addEventListener('click', () => { reportTab = b.dataset.rt; renderReports(); }));
  el.querySelector('#repPrintBtn').addEventListener('click', () => window.print());
  el.querySelector('#repCsvBtn').addEventListener('click', () => { exportRefillsCsv(state); toast('Refills CSV exported'); });
}

// ── 7. Reminders & Vehicle Documents ─────────────────────────────────────────
function renderReminders() {
  const el = $('view-reminders');
  el.innerHTML = `
    <div class="page-head">
      <div><h2>${safeHtml(t('nav_reminders'))}</h2><p class="sub">${state.reminders.length} maintenance · ${state.vehicleDocuments.length} document(s)</p></div>
      <div class="actions">
        <div class="tabs" id="remTabs">
          <button class="${remTab === 'reminders' ? 'active' : ''}" data-rmt="reminders">${safeHtml(t('tab_reminders'))}</button>
          <button class="${remTab === 'documents' ? 'active' : ''}" data-rmt="documents">${safeHtml(t('tab_documents'))}</button>
        </div>
        <button class="btn small" id="remAddBtn">＋ ${remTab === 'reminders' ? t('add_reminder') : t('add_document')}</button>
      </div>
    </div>
    <div class="panel">
      ${remTab === 'reminders'
        ? (state.reminders.length ? state.reminders.map(r => {
            const v = vehById(r.vehicleId);
            const ev = evaluateReminder(r, v?.currentOdometer || 0);
            const pillCls = ev.state === 'overdue' ? 'danger' : ev.state === 'due_soon' ? 'warn' : ev.state === 'done' ? 'ok' : '';
            return `<div class="list-item">
              <div class="list-main">
                <div class="list-title"><i class="veh-dot" style="background:${safeHtml(v?.color || '#14b8a6')}"></i>${safeHtml(r.title)} <span class="pill ${pillCls}">${safeHtml(t('rem_' + ev.state))}</span></div>
                <div class="list-meta">${safeHtml(v?.name || 'Vehicle')} · ${safeHtml(r.type)}${ev.dueDate ? ` · Due ${dateLabel(ev.dueDate)}` : ''}${ev.dueOdo ? ` · Due at ${fmtNum(ev.dueOdo, 0)} km` : ''}</div>
              </div>
              <div class="list-actions">
                ${r.status !== 'done' ? `<button class="btn secondary small" data-done-rem="${safeHtml(r.id)}">Done</button>` : ''}
                <button class="btn secondary small" data-edit-rem="${safeHtml(r.id)}">${safeHtml(t('edit'))}</button>
                <button class="btn danger small" data-del-rem="${safeHtml(r.id)}">${safeHtml(t('delete'))}</button>
              </div>
            </div>`;
          }).join('') : `<div class="empty">${safeHtml(t('no_data'))}</div>`)
        : (state.vehicleDocuments.length ? state.vehicleDocuments.map(d => {
            const v = vehById(d.vehicleId);
            const ev = evaluateDocument(d);
            const pillCls = ev.state === 'overdue' ? 'danger' : ev.state === 'due_soon' ? 'warn' : 'ok';
            return `<div class="list-item">
              <div class="list-main">
                <div class="list-title"><i class="veh-dot" style="background:${safeHtml(v?.color || '#14b8a6')}"></i>${safeHtml(d.type === 'Other' ? (d.customName || 'Document') : d.type)} <span class="pill ${pillCls}">${ev.daysLeft < 0 ? `${Math.abs(ev.daysLeft)}d expired` : `${ev.daysLeft}d left`}</span></div>
                <div class="list-meta">${safeHtml(v?.name || 'Vehicle')} · Expires ${dateLabel(d.expiryDate)}${d.notes ? ' · ' + safeHtml(d.notes) : ''}</div>
              </div>
              <div class="list-actions">
                <button class="btn secondary small" data-edit-doc="${safeHtml(d.id)}">${safeHtml(t('edit'))}</button>
                <button class="btn danger small" data-del-doc="${safeHtml(d.id)}">${safeHtml(t('delete'))}</button>
              </div>
            </div>`;
          }).join('') : `<div class="empty">${safeHtml(t('no_data'))}</div>`)
      }
    </div>
  `;

  el.querySelectorAll('#remTabs button').forEach(b => b.addEventListener('click', () => { remTab = b.dataset.rmt; renderReminders(); }));
  el.querySelector('#remAddBtn').addEventListener('click', () => remTab === 'reminders' ? modals.openReminderModal() : modals.openDocModal());
  el.querySelectorAll('[data-edit-rem]').forEach(b => b.addEventListener('click', () => modals.openReminderModal(b.dataset.editRem)));
  el.querySelectorAll('[data-done-rem]').forEach(b => b.addEventListener('click', async () => {
    const r = state.reminders.find(x => x.id === b.dataset.doneRem);
    if (!r) return;
    const v = vehById(r.vehicleId);
    r.lastDoneDate = todayISO();
    r.lastDoneOdometer = v?.currentOdometer || r.lastDoneOdometer || 0;
    if (!r.intervalMonths && !r.intervalKm) r.status = 'done';
    else { r.dueDate = ''; r.dueOdometer = null; }
    await putOne('reminders', r);
    await reloadAndRender();
    toast('Marked done');
  }));
  el.querySelectorAll('[data-del-rem]').forEach(b => b.addEventListener('click', async () => {
    await deleteOne('reminders', b.dataset.delRem); await reloadAndRender(); toast('Reminder deleted');
  }));
  el.querySelectorAll('[data-edit-doc]').forEach(b => b.addEventListener('click', () => modals.openDocModal(b.dataset.editDoc)));
  el.querySelectorAll('[data-del-doc]').forEach(b => b.addEventListener('click', async () => {
    await deleteOne('vehicleDocuments', b.dataset.delDoc); await reloadAndRender(); toast('Document deleted');
  }));
}

// ── 8. Settings, Backup, Transfer & Migration ────────────────────────────────
function renderSettings() {
  const el = $('view-settings');
  el.innerHTML = `
    <div class="page-head"><div><h2>${safeHtml(t('nav_settings'))}</h2><p class="sub">Appearance, cards, backups, migrations &amp; offline data</p></div></div>

    <div class="panel">
      <b>Appearance &amp; Language</b>
      <div class="form-grid" style="margin-top:8px">
        <div class="field"><label>Theme</label><select id="stTheme"><option value="dark" ${state.settings.theme === 'dark' ? 'selected' : ''}>Dark (default)</option><option value="light" ${state.settings.theme === 'light' ? 'selected' : ''}>Light</option></select></div>
        <div class="field"><label>${safeHtml(t('lang_label'))}</label><select id="stLang"><option value="en" ${state.settings.lang === 'en' ? 'selected' : ''}>English</option><option value="hi" ${state.settings.lang === 'hi' ? 'selected' : ''}>हिन्दी (Hindi)</option></select></div>
      </div>
      <label class="check-chip" style="margin-top:8px"><input type="checkbox" id="stWeekly" ${state.settings.weeklyAutoBackup ? 'checked' : ''}> Enable weekly automatic backup snapshot &amp; reminder</label>
    </div>

    <div class="panel">
      <b>Credit card budgets, billing cycles &amp; opening points</b>
      <p class="sub">Preserves Himanshu SBI (12th–11th) &amp; Richa SBI (23rd–22nd, statement day 22).</p>
      ${state.creditCards.map(c => `
        <div class="form-grid card-cfg" data-cid="${safeHtml(c.id)}" style="padding:10px 0;border-bottom:1px solid var(--line)">
          <div class="field"><label>Card name</label><input data-f="name" value="${safeHtml(c.name)}"></div>
          <div class="field"><label>Monthly budget (₹)</label><input data-f="budget" type="number" value="${Number(c.budget)}"></div>
          <div class="field"><label>Cycle start day (1–28)</label><input data-f="startDay" type="number" min="1" max="28" value="${Number(c.cycleStartDay)}"></div>
          <div class="field"><label>Payment due offset (days)</label><input data-f="dueOff" type="number" min="1" max="45" value="${Number(c.dueDayOffset) || 20}"></div>
          <div class="field"><label>Planned fill-ups</label><input data-f="planned" type="number" min="1" max="20" value="${Number(c.plannedTxns) || 3}"></div>
          <div class="field"><label>Opening reward points</label><input data-f="opening" type="number" min="0" value="${Number(c.openingPoints) || 0}"></div>
        </div>
      `).join('')}
      <button class="btn small" id="saveCardCfgBtn" style="margin-top:10px">Save card settings</button>
    </div>

    <div class="panel">
      <b>Backup, Phone-to-Phone Transfer &amp; Imports</b>
      <p class="sub">Last manual backup: ${state.settings.lastBackupAt ? new Date(state.settings.lastBackupAt).toLocaleString('en-IN') : 'Never'} · Auto snapshot: ${state.settings.lastAutoBackupAt ? new Date(state.settings.lastAutoBackupAt).toLocaleString('en-IN') : 'None yet'}</p>
      <div class="actions" style="margin:10px 0">
        <button class="btn small" id="expJsonBtn">⬇ Manual JSON backup</button>
        <button class="btn secondary small" id="shareBackupBtn">📲 Phone-to-phone transfer</button>
        <button class="btn secondary small" id="expAutoBtn">Restore auto snapshot</button>
      </div>
      <div class="actions" style="margin:8px 0">
        <button class="btn secondary small" id="expRefCsvBtn">Export refills CSV</button>
        <button class="btn secondary small" id="expExpCsvBtn">Export expenses CSV</button>
        <button class="btn secondary small" id="expTxnCsvBtn">Export card txns CSV</button>
      </div>
      <hr class="sep">
      <div class="form-grid">
        <div class="field"><label>Import mode</label><select id="impMode"><option value="merge">Safe merge (keep existing)</option><option value="replace">Replace all data</option></select></div>
        <div class="field"><label>Import file (auto-detects format)</label>
          <div class="actions">
            <button class="btn small" id="impPickBtn">Import JSON / CSV</button>
            <button class="btn secondary small" id="checkLegacyBtn">Scan FuelTrackerDB_v1</button>
          </div>
        </div>
      </div>
      <p class="sub">Supports: Unified v2 JSON · Fuel Tracker v1 JSON · Fuel Log backup JSON (<code>fuellog-backup</code>) · Fuel Log Refuels &amp; Expenses CSV.</p>
    </div>

    <div class="panel">
      <b>Local database &amp; safety</b>
      <p class="sub">Active DB: <code>FuelAndCardDB_v2</code> (IndexedDB, offline-first, zero cloud login). Legacy <code>FuelTrackerDB_v1</code> is never deleted or modified.</p>
      <button class="btn danger small" id="resetAllBtn">Reset local data</button>
    </div>
  `;

  el.querySelector('#stTheme').addEventListener('change', async e => { await saveSettings({ theme: e.target.value }); await reloadAndRender(); });
  el.querySelector('#stLang').addEventListener('change', async e => { await saveSettings({ lang: e.target.value }); await reloadAndRender(); });
  el.querySelector('#stWeekly').addEventListener('change', async e => { await saveSettings({ weeklyAutoBackup: e.target.checked }); await reloadAndRender(); toast('Preference saved'); });

  el.querySelector('#saveCardCfgBtn').addEventListener('click', async () => {
    for (const row of el.querySelectorAll('.card-cfg')) {
      const c = cardById(row.dataset.cid);
      if (!c) continue;
      const startDay = Math.max(1, Math.min(28, Number(row.querySelector('[data-f="startDay"]').value) || 12));
      c.name = row.querySelector('[data-f="name"]').value.trim() || c.name;
      c.budget = Math.max(1, Number(row.querySelector('[data-f="budget"]').value) || c.budget);
      c.cycleStartDay = startDay;
      c.statementDay = startDay === 1 ? 28 : startDay - 1;
      c.dueDayOffset = Math.max(1, Math.min(45, Number(row.querySelector('[data-f="dueOff"]').value) || 20));
      c.plannedTxns = Math.max(1, Math.min(20, Number(row.querySelector('[data-f="planned"]').value) || 3));
      c.openingPoints = Math.max(0, Math.floor(Number(row.querySelector('[data-f="opening"]').value) || 0));
      await putOne('creditCards', c);
    }
    await reloadAndRender();
    toast('Card settings saved');
  });

  el.querySelector('#expJsonBtn').addEventListener('click', doJsonBackup);
  el.querySelector('#shareBackupBtn').addEventListener('click', async () => {
    const json = serializeUnifiedBackup(state);
    const res = await shareOrDownloadFile(`fuel-card-transfer-${todayISO()}.json`, json, 'application/json');
    if (res !== 'cancelled') {
      await saveSettings({ lastBackupAt: new Date().toISOString() });
      toast(res === 'shared' ? 'Transfer file shared' : 'Transfer file downloaded');
    }
  });
  el.querySelector('#expAutoBtn').addEventListener('click', async () => {
    const snap = await getWeeklyAutoSnapshot();
    if (!snap?.json) { toast('No automatic snapshot saved yet'); return; }
    handleImportText(snap.json, 'auto-snapshot.json', 'merge');
  });
  el.querySelector('#expRefCsvBtn').addEventListener('click', () => { exportRefillsCsv(state); toast('Refills CSV exported'); });
  el.querySelector('#expExpCsvBtn').addEventListener('click', () => { exportExpensesCsv(state); toast('Expenses CSV exported'); });
  el.querySelector('#expTxnCsvBtn').addEventListener('click', () => { exportCardTxnsCsv(state); toast('Card transactions CSV exported'); });
  el.querySelector('#impPickBtn').addEventListener('click', () => {
    pendingImportMode = el.querySelector('#impMode').value;
    $('hiddenImportInput').click();
  });
  el.querySelector('#checkLegacyBtn').addEventListener('click', async () => {
    legacySnapshot = await detectLegacyFuelTrackerDB();
    if (!legacySnapshot) toast('No FuelTrackerDB_v1 found on this origin');
    else startLegacyMigration();
  });
  el.querySelector('#resetAllBtn').addEventListener('click', () => {
    modals.confirmDelete({
      title: 'Erase all Fuel & Card Tracker data?',
      message: 'This clears FuelAndCardDB_v2 and restores default vehicles and cards. Export a backup first! (FuelTrackerDB_v1 is untouched.)',
      confirmText: 'Reset Everything',
      onConfirm: async () => {
        await resetAllData();
        await reloadAndRender();
        toast('Local data reset');
      },
    });
  });
}

async function doJsonBackup() {
  const now = new Date().toISOString();
  const json = serializeUnifiedBackup(state, now);
  triggerDownload(`fuel-card-tracker-backup-${todayISO()}.json`, new Blob([json], { type: 'application/json' }));
  await saveSettings({ lastBackupAt: now });
  await reloadAndRender();
  toast('JSON backup exported');
}

function startLegacyMigration() {
  if (!legacySnapshot) return;
  const incoming = parseFuelTrackerV1(legacySnapshot, state.vehicles, state.creditCards);
  const preview = buildImportPreview(incoming, state, 'merge');
  modals.openImportPreviewModal(preview, async () => {
    await applyBulkWrite({
      puts: preview.puts,
      migrationLog: { source: 'FuelTrackerDB_v1', at: new Date().toISOString(), summary: preview.summary },
    });
    await saveSettings({ migratedFromV1: true });
    await reloadAndRender();
    toast('Fuel Tracker v1 migrated safely!');
  });
}

function handleImportText(text, filename, mode) {
  try {
    const fmt = detectImportFormat(text, filename);
    let incoming;
    if (fmt === 'unified_v2') {
      const parsed = JSON.parse(text);
      incoming = { sourceLabel: 'Unified Backup v2', ...(parsed.data || parsed) };
    } else if (fmt === 'fuel_tracker_v1') {
      incoming = parseFuelTrackerV1(JSON.parse(text), state.vehicles, state.creditCards);
    } else if (fmt === 'fuel_log_json') {
      incoming = parseFuelLogBackup(JSON.parse(text), state.vehicles);
    } else if (fmt === 'fuel_log_refuels_csv') {
      incoming = parseFuelLogRefuelsCsv(text, state.vehicles);
    } else if (fmt === 'fuel_log_expenses_csv') {
      incoming = parseFuelLogExpensesCsv(text, state.vehicles);
    } else {
      throw new Error('Unrecognized backup format. Expected Fuel & Card Tracker v2 JSON, Fuel Tracker v1 JSON, Fuel Log JSON, or Fuel Log CSV.');
    }
    const preview = buildImportPreview(incoming, state, mode);
    modals.openImportPreviewModal(preview, async () => {
      if (mode === 'replace') {
        // Safety download of existing data before any replace!
        triggerDownload(`pre-replace-safety-${todayISO()}.json`, new Blob([serializeUnifiedBackup(state)], { type: 'application/json' }));
      }
      await applyBulkWrite({
        puts: preview.puts,
        clearAll: mode === 'replace',
        migrationLog: { source: incoming.sourceLabel || fmt, at: new Date().toISOString(), mode, summary: preview.summary },
      });
      if (incoming.settings && mode === 'replace') await saveSettings(incoming.settings);
      await reloadAndRender();
      toast(`Imported from ${incoming.sourceLabel || fmt}`);
    });
  } catch (err) {
    toast('Import failed: ' + err.message);
  }
}

// ── Global Event Wiring & Boot ───────────────────────────────────────────────
function wireGlobalEvents() {
  document.querySelectorAll('[data-nav]').forEach(btn => {
    btn.addEventListener('click', () => navigate(btn.dataset.nav));
  });
  document.body.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-action]')?.dataset.action;
    if (!act) return;
    if (act === 'open-refill') modals.openRefillModal();
    else if (act === 'open-more') modals.openMoreMenu(navigate);
    else if (act === 'toggle-theme') {
      await saveSettings({ theme: state.settings.theme === 'dark' ? 'light' : 'dark' });
      await reloadAndRender();
    } else if (act === 'toggle-lang') {
      await saveSettings({ lang: state.settings.lang === 'hi' ? 'en' : 'hi' });
      await reloadAndRender();
    }
  });
  $('hiddenImportInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    handleImportText(text, file.name, pendingImportMode);
    e.target.value = '';
  });
  window.addEventListener('online', updateNetworkBadge);
  window.addEventListener('offline', updateNetworkBadge);
}

async function maybeRunWeeklyAutoSnapshot() {
  if (!state.settings.weeklyAutoBackup) return;
  const last = state.settings.lastAutoBackupAt;
  const days = last ? daysBetween(last.slice(0, 10), todayISO()) : 999;
  if (days >= 7 && (state.fuelRefills.length || state.cardTransactions.length)) {
    try { await saveWeeklyAutoSnapshot(serializeUnifiedBackup(state)); } catch { /* non-fatal */ }
  }
}

async function init() {
  wireGlobalEvents();
  try {
    await openDB();
    await ensureDefaults();
    state = await loadSnapshot();
    legacySnapshot = await detectLegacyFuelTrackerDB();
    applyThemeAndLang();
    renderBanners();
    renderDashboard();
    await maybeRunWeeklyAutoSnapshot();
  } catch (err) {
    $('view-dashboard').innerHTML = `<div class="panel"><b>Local storage unavailable</b><p class="sub">${safeHtml(err.message)}</p></div>`;
  }
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

document.addEventListener('DOMContentLoaded', init);
