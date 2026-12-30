/**
 * Fuel & Card Tracker — Pure Domain Logic (zero DOM dependencies, Node-testable)
 * Covers: defaults, date helpers, credit-card billing cycles, SBI BPCL Octane
 * reward & points-wallet calculations, mileage engine (full-tank, fuel-light,
 * missed-before, dual-fuel petrol+CNG), reminders & document expiry checks.
 */

export const REWARD_RULES = Object.freeze({
  pointsPer100: 25,
  pointValue: 0.25,
  pointsCap: 2500,
  eligibleSpendCap: 10000,
  surchargeRate: 0.01,
  surchargeTxnCap: 4000,
  surchargeCycleCap: 100,
  eligibleStationRegex: 'BPCL',
});

export const VEHICLE_COLORS = [
  '#14b8a6', // teal
  '#3b82f6', // blue
  '#f59e0b', // amber
  '#ef4444', // coral-red
  '#ec4899', // pink
  '#22c55e', // green
  '#8b5cf6', // indigo-violet (user-selectable vehicle tag only)
  '#06b6d4', // cyan
];

export const VEHICLE_TYPES = ['Car', 'Scooter', 'Bike', 'Other'];
export const FUEL_TYPES = ['Petrol', 'Diesel', 'CNG', 'Petrol + CNG'];
export const PAYMENT_METHODS = [
  { id: 'credit_card', labelKey: 'pay_credit_card' },
  { id: 'reward_points', labelKey: 'pay_reward_points' },
  { id: 'upi', labelKey: 'pay_upi' },
  { id: 'cash', labelKey: 'pay_cash' },
  { id: 'debit_card', labelKey: 'pay_debit_card' },
  { id: 'other', labelKey: 'pay_other' },
];
export const CARD_PAYMENT_MODES = [
  { id: 'POS', labelKey: 'mode_pos' },
  { id: 'UPI', labelKey: 'mode_rupay_upi' },
  { id: 'OTHER', labelKey: 'mode_other_card' },
];
export const EXPENSE_CATEGORIES = [
  'Servicing', 'Insurance', 'PUC', 'Repairs', 'Tyres', 'Battery', 'Parts', 'Wash', 'Parking / Toll', 'Other',
];
export const DOCUMENT_TYPES = [
  'Insurance', 'PUC', 'Registration (RC)', 'Fitness', 'Driving licence', 'Other',
];
export const REMINDER_TYPES = [
  'Servicing', 'Maintenance', 'Insurance', 'PUC', 'Custom',
];

export function defaultVehicles() {
  const now = new Date().toISOString();
  return [
    {
      id: 'veh_fronx', name: 'Fronx', legacyName: 'Fronx', type: 'Car',
      fuelType: 'Petrol', secondFuel: null, currentOdometer: 0, startOdometer: 0,
      tankCapacityL: null, reserveL: null, cngCapacityKg: null,
      color: VEHICLE_COLORS[0], archived: false, createdAt: now, updatedAt: now,
    },
    {
      id: 'veh_ciaz', name: 'Ciaz', legacyName: 'Ciaz', type: 'Car',
      fuelType: 'Petrol', secondFuel: null, currentOdometer: 0, startOdometer: 0,
      tankCapacityL: null, reserveL: null, cngCapacityKg: null,
      color: VEHICLE_COLORS[1], archived: false, createdAt: now, updatedAt: now,
    },
    {
      id: 'veh_celerio', name: 'Celerio', legacyName: 'Celerio', type: 'Car',
      fuelType: 'Petrol', secondFuel: null, currentOdometer: 0, startOdometer: 0,
      tankCapacityL: null, reserveL: null, cngCapacityKg: null,
      color: VEHICLE_COLORS[2], archived: false, createdAt: now, updatedAt: now,
    },
  ];
}

export function defaultCards() {
  const now = new Date().toISOString();
  return [
    {
      id: 'card_himanshu',
      name: 'Himanshu SBI Fuel',
      type: 'SBI BPCL Octane',
      issuer: 'SBI Card',
      budget: 10000,
      cycleStartDay: 12,
      statementDay: 11,
      dueDayOffset: 20,
      plannedTxns: 3,
      openingPoints: 0,
      rewardProfile: { ...REWARD_RULES },
      active: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'card_richa',
      name: 'Richa SBI Fuel Card',
      type: 'SBI BPCL Octane',
      issuer: 'SBI Card',
      budget: 10000,
      cycleStartDay: 23,
      statementDay: 22,
      dueDayOffset: 20,
      plannedTxns: 3,
      openingPoints: 0,
      rewardProfile: { ...REWARD_RULES },
      active: true,
      createdAt: now,
      updatedAt: now,
    },
  ];
}

export function defaultSettings() {
  return {
    theme: 'dark',
    lang: 'en',
    currency: 'INR',
    weeklyAutoBackup: true,
    lastBackupAt: null,
    lastAutoBackupAt: null,
    includeReceiptsInBackup: false,
    migratedFromV1: false,
  };
}

// ── Utility helpers ──────────────────────────────────────────────────────────

export function uid(prefix = 'id') {
  const rand = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID().slice(0, 12)
    : Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  return `${prefix}_${rand}`;
}

export function safeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export function fmtMoney(n, decimals = 0) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '₹0';
  const sign = num < 0 ? '-' : '';
  return sign + '₹' + Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function fmtNum(n, decimals = 1) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function fmtKmpl(n, unit = 'L') {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `${num.toFixed(1)} km/${unit}`;
}

export function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function todayISO() {
  return iso(new Date());
}

export function parseDate(s) {
  if (!s || typeof s !== 'string') return new Date();
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function epochToLocalDate(ms) {
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return todayISO();
  return iso(d);
}

export function epochToLocalTime(ms) {
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function addDays(dateStr, days) {
  const d = parseDate(dateStr);
  d.setDate(d.getDate() + Number(days || 0));
  return iso(d);
}

export function addMonths(dateStr, months) {
  const d = parseDate(dateStr);
  const origDay = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + Number(months || 0));
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(origDay, lastDay));
  return iso(d);
}

export function daysBetween(aStr, bStr) {
  const a = parseDate(aStr);
  const b = parseDate(bStr);
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

export function dateLabel(s, locale = 'en-IN') {
  if (!s) return '—';
  return parseDate(s).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function shortDate(s, locale = 'en-IN') {
  if (!s) return '—';
  return parseDate(s).toLocaleDateString(locale, { day: 'numeric', month: 'short' });
}

export function monthLabel(ym, locale = 'en-IN') {
  if (!ym || ym.length < 7) return ym || '';
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(locale, { month: 'short', year: '2-digit' });
}

// ── Billing Cycle Engine (Preserves exact Fuel Tracker 12–11 & 23–22 logic) ─

/**
 * Returns the billing cycle containing `dateInput` for a card whose cycle starts on `cycleStartDay`.
 * Example: cycleStartDay = 12 → 12th of month to 11th of next month (statement day 11).
 * Example: cycleStartDay = 23 → 23rd of month to 22nd of next month (statement day 22).
 */
export function cycleBounds(dateInput = new Date(), cycleStartDay = 12) {
  const day = Math.max(1, Math.min(28, Number(cycleStartDay) || 12));
  const date = typeof dateInput === 'string' ? parseDate(dateInput) : new Date(dateInput.getTime());
  let y = date.getFullYear();
  let m = date.getMonth();
  if (date.getDate() < day) {
    m -= 1;
    if (m < 0) { m = 11; y -= 1; }
  }
  const start = new Date(y, m, day);
  // Day 0 of next month is last day of current month; day - 1 handles startDay === 1 cleanly.
  const end = new Date(y, m + 1, day - 1);
  return {
    start: iso(start),
    end: iso(end),
    label: `${start.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} – ${end.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`,
    shortLabel: `${start.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} – ${end.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`,
  };
}

export function cycleKeyFor(dateStr, card) {
  return cycleBounds(dateStr, Number(card?.cycleStartDay) || 12).start;
}

export function statementInfoForCycle(cycleStart, card) {
  const bounds = cycleBounds(cycleStart, Number(card?.cycleStartDay) || 12);
  const dueOffset = Number(card?.dueDayOffset) > 0 ? Number(card.dueDayOffset) : 20;
  const statementDate = bounds.end;
  const dueDate = addDays(statementDate, dueOffset);
  return {
    cycleStart: bounds.start,
    cycleEnd: bounds.end,
    statementDate,
    dueDate,
    label: bounds.label,
  };
}

export function listRecentCycles(card, count = 6, refDate = new Date()) {
  const startDay = Number(card?.cycleStartDay) || 12;
  const cycles = [];
  let cursor = parseDate(cycleBounds(refDate, startDay).start);
  for (let i = 0; i < count; i++) {
    const c = cycleBounds(cursor, startDay);
    const info = statementInfoForCycle(c.start, card);
    cycles.push({ ...c, statementDate: info.statementDate, dueDate: info.dueDate });
    cursor = new Date(cursor.getFullYear(), cursor.getMonth() - 1, startDay);
  }
  return cycles;
}

export function upcomingPaymentInfo(card, statements = [], cardTxns = [], refDate = todayISO()) {
  const cycles = listRecentCycles(card, 3, parseDate(refDate));
  const candidates = [];
  for (const c of cycles) {
    const stmt = statements.find(s => s.cardId === card.id && s.cycleStart === c.start);
    const txns = cardTxns.filter(t => t.cardId === card.id && t.date >= c.start && t.date <= c.end);
    const spend = txns.reduce((sum, t) => sum + Number(t.amount || 0), 0);
    const billed = stmt?.billedAmount != null ? Number(stmt.billedAmount) : spend;
    const paid = Number(stmt?.paidAmount || 0);
    const remaining = Math.max(0, billed - paid);
    const isPaid = stmt?.status === 'paid' || (billed > 0 && paid >= billed);
    if (!isPaid && remaining > 0) {
      candidates.push({
        cardId: card.id,
        cardName: card.name,
        cycleStart: c.start,
        cycleEnd: c.end,
        statementDate: c.statementDate,
        dueDate: stmt?.dueDate || c.dueDate,
        amountDue: remaining,
        isCurrentCycle: c.start === cycles[0].start,
        daysUntilDue: daysBetween(refDate, stmt?.dueDate || c.dueDate),
        status: stmt?.status || (c.end < refDate ? 'generated' : 'open'),
      });
    }
  }
  candidates.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  return candidates;
}

// ── SBI BPCL Octane Reward Rules & Points Wallet ─────────────────────────────

export function rulesFor(card) {
  return { ...REWARD_RULES, ...(card?.rewardProfile || {}) };
}

export function isEligibleFuel(txn, card = null) {
  if (!txn) return false;
  if (txn.kind && txn.kind !== 'fuel') return false;
  const rules = rulesFor(card);
  const re = new RegExp(rules.eligibleStationRegex || 'BPCL', 'i');
  return txn.paymentMode === 'POS' && re.test(String(txn.station || txn.merchant || ''));
}

export function rewardStatsForCycle(allCardTxns, card, cycleStart = null) {
  const startDay = Number(card?.cycleStartDay) || 12;
  const bounds = cycleStart ? cycleBounds(cycleStart, startDay) : cycleBounds(new Date(), startDay);
  const rules = rulesFor(card);
  const txns = allCardTxns.filter(t => t.cardId === card.id && t.date >= bounds.start && t.date <= bounds.end);
  const totalSpend = txns.reduce((s, t) => s + Number(t.amount || 0), 0);
  const fuelTxns = txns.filter(t => !t.kind || t.kind === 'fuel');
  const nonFuelTxns = txns.filter(t => t.kind === 'non_fuel' || t.kind === 'expense');
  const eligible = fuelTxns.filter(t => isEligibleFuel(t, card));
  const eligibleSpend = eligible.reduce((s, t) => s + Number(t.amount || 0), 0);
  const pointsRaw = eligible.reduce((s, t) => s + Math.floor(Number(t.amount || 0) / 100) * rules.pointsPer100, 0);
  const points = Math.min(rules.pointsCap, pointsRaw);
  const rewardValue = points * rules.pointValue;
  const surchargeRaw = eligible.reduce((s, t) => s + Math.min(Number(t.amount || 0), rules.surchargeTxnCap) * rules.surchargeRate, 0);
  const surcharge = Math.min(rules.surchargeCycleCap, surchargeRaw);
  const unknown = fuelTxns.filter(t => !t.paymentMode).length;
  const budget = Number(card?.budget) || rules.eligibleSpendCap;
  const capForNext = Math.min(rules.eligibleSpendCap, budget);
  const remainingEligible = Math.max(0, capForNext - eligibleSpend);
  const planned = Number(card?.plannedTxns) || 3;
  const left = Math.max(1, planned - eligible.length);
  const nextSuggested = remainingEligible > 0
    ? Math.min(rules.surchargeTxnCap, Math.floor((remainingEligible / left) / 100) * 100)
    : 0;
  return {
    bounds, txns, fuelTxns, nonFuelTxns, eligible,
    totalSpend, eligibleSpend,
    nonFuelSpend: nonFuelTxns.reduce((s, t) => s + Number(t.amount || 0), 0),
    fuelSpend: fuelTxns.reduce((s, t) => s + Number(t.amount || 0), 0),
    points, pointsRaw, rewardValue, surcharge, unknown,
    budget, budgetLeft: Math.max(0, budget - totalSpend),
    remainingEligible, nextSuggested,
    eligibleCount: eligible.length, planned,
  };
}

export function lifetimeEarnedPoints(allCardTxns, card) {
  const rules = rulesFor(card);
  const groups = {};
  allCardTxns
    .filter(t => t.cardId === card.id && isEligibleFuel(t, card))
    .forEach(t => {
      const k = cycleKeyFor(t.date, card);
      groups[k] = (groups[k] || 0) + Math.floor(Number(t.amount || 0) / 100) * rules.pointsPer100;
    });
  return Object.values(groups).reduce((sum, n) => sum + Math.min(rules.pointsCap, n), 0);
}

export function pointsWalletStats(allCardTxns, redemptions, card) {
  const rules = rulesFor(card);
  const opening = Math.max(0, Number(card?.openingPoints) || 0);
  const earned = lifetimeEarnedPoints(allCardTxns, card);
  const redeemed = redemptions
    .filter(r => r.cardId === card.id)
    .reduce((n, r) => n + Number(r.points || 0), 0);
  const balance = opening + earned - redeemed;
  return { opening, earned, redeemed, balance, value: balance * rules.pointValue };
}

/**
 * Correctly calculates reward points and surcharge waiver per card per billing cycle
 * for any selected date range (fixing Fuel Tracker's single-cap-across-all-cycles bug).
 */
export function rewardSummaryForRange(allCardTxns, cards, fromStr = '', toStr = '') {
  let eligibleSpend = 0;
  let totalPoints = 0;
  let totalSurcharge = 0;
  let totalValue = 0;

  for (const card of cards) {
    const rules = rulesFor(card);
    const groups = {};
    allCardTxns
      .filter(t => t.cardId === card.id && (!fromStr || t.date >= fromStr) && (!toStr || t.date <= toStr) && isEligibleFuel(t, card))
      .forEach(t => {
        const k = cycleKeyFor(t.date, card);
        if (!groups[k]) groups[k] = [];
        groups[k].push(t);
      });
    for (const txns of Object.values(groups)) {
      const cSpend = txns.reduce((s, t) => s + Number(t.amount || 0), 0);
      const cPts = Math.min(rules.pointsCap, txns.reduce((s, t) => s + Math.floor(Number(t.amount || 0) / 100) * rules.pointsPer100, 0));
      const cSur = Math.min(rules.surchargeCycleCap, txns.reduce((s, t) => s + Math.min(Number(t.amount || 0), rules.surchargeTxnCap) * rules.surchargeRate, 0));
      eligibleSpend += cSpend;
      totalPoints += cPts;
      totalValue += cPts * rules.pointValue;
      totalSurcharge += cSur;
    }
  }
  return { eligibleSpend, totalPoints, totalValue, totalSurcharge };
}

// ── Clean-Room Mileage & Vehicle Statistics Engine ───────────────────────────

function sortRefills(list) {
  return [...list].sort((a, b) => {
    const d = (a.date || '').localeCompare(b.date || '');
    if (d !== 0) return d;
    const t = (a.time || '').localeCompare(b.time || '');
    if (t !== 0) return t;
    return (Number(a.odometer) || 0) - (Number(b.odometer) || 0);
  });
}

function validOdoLitres(r) {
  return r && Number.isFinite(Number(r.odometer)) && Number(r.odometer) > 0
    && Number.isFinite(Number(r.litres)) && Number(r.litres) > 0;
}

/**
 * Computes exact mileage segments using two industry-standard reference methods:
 *  - Tank-full to tank-full: fuel consumed between full A and full B is sum of (A+1 .. B).
 *  - Fuel-light to fuel-light: fuel consumed between light A and light B is sum of [A .. B-1].
 * Resets trackers whenever `missedBefore` is true so missing refills never corrupt km/L.
 */
export function computeExactSegments(refills) {
  const ordered = sortRefills(refills).filter(validOdoLitres);
  const segments = [];
  let lastFullIdx = -1;
  let lastLightIdx = -1;

  for (let i = 0; i < ordered.length; i++) {
    const cur = ordered[i];
    if (cur.missedBefore) {
      lastFullIdx = -1;
      lastLightIdx = -1;
    }
    if (cur.isFuelLightOn) {
      if (lastLightIdx >= 0) {
        const dist = Number(cur.odometer) - Number(ordered[lastLightIdx].odometer);
        let qty = 0;
        for (let k = lastLightIdx; k < i; k++) qty += Number(ordered[k].litres);
        if (dist > 0 && qty > 0) {
          const kmpl = dist / qty;
          if (kmpl >= 1 && kmpl <= 150) {
            segments.push({
              method: 'fuel_light',
              startDate: ordered[lastLightIdx].date,
              endDate: cur.date,
              startOdo: Number(ordered[lastLightIdx].odometer),
              endOdo: Number(cur.odometer),
              distance: dist,
              litres: qty,
              kmpl,
            });
          }
        }
      }
      lastLightIdx = i;
    }
    if (cur.isTankFull) {
      if (lastFullIdx >= 0) {
        const dist = Number(cur.odometer) - Number(ordered[lastFullIdx].odometer);
        let qty = 0;
        for (let k = lastFullIdx + 1; k <= i; k++) qty += Number(ordered[k].litres);
        if (dist > 0 && qty > 0) {
          const kmpl = dist / qty;
          if (kmpl >= 1 && kmpl <= 150) {
            segments.push({
              method: 'tank_full',
              startDate: ordered[lastFullIdx].date,
              endDate: cur.date,
              startOdo: Number(ordered[lastFullIdx].odometer),
              endOdo: Number(cur.odometer),
              distance: dist,
              litres: qty,
              kmpl,
            });
          }
        }
      }
      lastFullIdx = i;
    }
  }
  return segments.sort((a, b) => a.endDate.localeCompare(b.endDate));
}

export function computeVehicleStats(allRefills, vehicle, options = {}) {
  const { fromDate = '', toDate = '' } = options;
  const isDual = vehicle?.fuelType === 'Petrol + CNG' || Boolean(vehicle?.secondFuel);
  const vehRefills = sortRefills(
    allRefills.filter(r => r.vehicleId === vehicle.id && (!fromDate || r.date >= fromDate) && (!toDate || r.date <= toDate))
  );

  const totalSpend = vehRefills.reduce((s, r) => s + Number(r.totalAmount || 0), 0);
  const petrolRefills = vehRefills.filter(r => (r.fuelSubtype || (vehicle.fuelType === 'CNG' ? 'CNG' : vehicle.fuelType === 'Diesel' ? 'Diesel' : 'Petrol')) !== 'CNG');
  const cngRefills = vehRefills.filter(r => r.fuelSubtype === 'CNG' || (!isDual && vehicle.fuelType === 'CNG'));

  const totalLitres = isDual
    ? petrolRefills.reduce((s, r) => s + (Number(r.litres) || 0), 0)
    : (vehicle.fuelType === 'CNG' ? 0 : vehRefills.reduce((s, r) => s + (Number(r.litres) || 0), 0));
  const totalCngKg = cngRefills.reduce((s, r) => s + (Number(r.litres) || 0), 0);
  const petrolSpend = petrolRefills.reduce((s, r) => s + Number(r.totalAmount || 0), 0);
  const cngSpend = isDual ? cngRefills.reduce((s, r) => s + Number(r.totalAmount || 0), 0) : (vehicle.fuelType === 'CNG' ? totalSpend : 0);

  const odoReadings = vehRefills
    .map(r => Number(r.odometer))
    .filter(n => Number.isFinite(n) && n > 0);
  let distance = 0;
  let latestOdo = Number(vehicle.currentOdometer) || 0;
  if (odoReadings.length >= 2) {
    distance = Math.max(0, Math.max(...odoReadings) - Math.min(...odoReadings));
    latestOdo = Math.max(latestOdo, Math.max(...odoReadings));
  } else if (odoReadings.length === 1) {
    latestOdo = Math.max(latestOdo, odoReadings[0]);
    if (Number(vehicle.startOdometer) > 0 && odoReadings[0] > Number(vehicle.startOdometer)) {
      distance = odoReadings[0] - Number(vehicle.startOdometer);
    }
  }

  // Months span for average monthly running & spending
  let monthsSpan = 1;
  if (vehRefills.length >= 2) {
    const days = Math.max(1, daysBetween(vehRefills[0].date, vehRefills[vehRefills.length - 1].date));
    monthsSpan = Math.max(1, days / 30.4375);
  }
  const avgMonthlyKm = distance > 0 ? distance / monthsSpan : null;
  const costPerKm = distance > 0 && totalSpend > 0 ? totalSpend / distance : null;

  // Primary exact segments (prefer single fuel if not dual; for dual-fuel compute separately)
  const segments = isDual
    ? computeExactSegments(petrolRefills)
    : computeExactSegments(vehRefills);
  const cngSegments = isDual ? computeExactSegments(cngRefills) : [];

  let avgMileage = null;
  let latestMileage = null;
  let bestMileage = null;
  let worstMileage = null;
  let mileageMethod = null;
  let isExact = false;

  if (segments.length > 0) {
    const totalSegDist = segments.reduce((s, x) => s + x.distance, 0);
    const totalSegQty = segments.reduce((s, x) => s + x.litres, 0);
    avgMileage = totalSegQty > 0 ? totalSegDist / totalSegQty : null;
    latestMileage = segments[segments.length - 1].kmpl;
    bestMileage = Math.max(...segments.map(x => x.kmpl));
    worstMileage = Math.min(...segments.map(x => x.kmpl));
    mileageMethod = segments[segments.length - 1].method;
    isExact = true;
  }

  // Price per unit trend
  const priceTrend = vehRefills
    .filter(r => Number(r.pricePerLitre) > 0 || (Number(r.totalAmount) > 0 && Number(r.litres) > 0))
    .map(r => ({
      date: r.date,
      fuel: r.fuelSubtype || (vehicle.fuelType === 'CNG' ? 'CNG' : 'Petrol'),
      price: Number(r.pricePerLitre) > 0 ? Number(r.pricePerLitre) : Number(r.totalAmount) / Number(r.litres),
    }));

  const unit = vehicle.fuelType === 'CNG' ? 'kg' : 'L';
  const legacyCount = vehRefills.filter(r => !validOdoLitres(r)).length;
  const hasInsufficientData = avgMileage === null;

  return {
    vehicleId: vehicle.id,
    unit,
    isDual,
    refillCount: vehRefills.length,
    validMileageRefills: vehRefills.filter(validOdoLitres).length,
    legacyCount,
    totalSpend,
    petrolSpend,
    cngSpend,
    totalLitres,
    totalCngKg,
    distance,
    latestOdo,
    avgMonthlyKm,
    costPerKm,
    avgMileage,
    latestMileage,
    bestMileage,
    worstMileage,
    mileageMethod,
    isExact,
    hasInsufficientData,
    segments,
    cngSegments,
    cngAvgMileage: cngSegments.length
      ? cngSegments.reduce((s, x) => s + x.distance, 0) / Math.max(0.0001, cngSegments.reduce((s, x) => s + x.litres, 0))
      : null,
    priceTrend,
  };
}

// ── Reminders & Document Expiry Evaluation ───────────────────────────────────

export function evaluateReminder(rem, currentOdo = 0, refDate = todayISO()) {
  if (!rem || rem.status === 'done') return { state: 'done', summaryKey: 'rem_done', daysLeft: null, kmLeft: null };
  let dueDate = rem.dueDate || null;
  if (!dueDate && rem.lastDoneDate && Number(rem.intervalMonths) > 0) {
    dueDate = addMonths(rem.lastDoneDate, Number(rem.intervalMonths));
  }
  let dueOdo = Number(rem.dueOdometer) > 0 ? Number(rem.dueOdometer) : null;
  if (!dueOdo && Number(rem.lastDoneOdometer) >= 0 && Number(rem.intervalKm) > 0) {
    dueOdo = Number(rem.lastDoneOdometer) + Number(rem.intervalKm);
  }
  const daysLeft = dueDate ? daysBetween(refDate, dueDate) : null;
  const kmLeft = (dueOdo && Number(currentOdo) > 0) ? Math.round(dueOdo - Number(currentOdo)) : null;

  let state = 'ok';
  if ((daysLeft !== null && daysLeft < 0) || (kmLeft !== null && kmLeft < 0)) state = 'overdue';
  else if ((daysLeft !== null && daysLeft <= 15) || (kmLeft !== null && kmLeft <= 500)) state = 'due_soon';
  return { state, dueDate, dueOdo, daysLeft, kmLeft };
}

export function evaluateDocument(doc, refDate = todayISO()) {
  if (!doc || !doc.expiryDate) return { state: 'ok', daysLeft: null };
  const daysLeft = daysBetween(refDate, doc.expiryDate);
  const state = daysLeft < 0 ? 'overdue' : daysLeft <= 30 ? 'due_soon' : 'ok';
  return { state, daysLeft, expiryDate: doc.expiryDate };
}
