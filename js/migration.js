/**
 * Fuel & Card Tracker — Safe Migration & Import Parsers (pure JS, Node-testable)
 * Supports:
 *  1. Legacy Fuel Tracker v1 (IndexedDB snapshot OR exported JSON)
 *  2. Fuel Log backup JSON (format: "fuellog-backup", schema 2 & 3)
 *  3. Fuel Log CSV exports (refuels & expenses)
 *  4. Fuel Tracker CSV export
 *  5. Unified Fuel & Card Tracker v2 JSON backup
 *
 * Guarantees: never silently overwrites existing user data; produces a preview
 * diff of new / skipped duplicates / conflicts before any write occurs.
 */
import {
  REWARD_RULES, VEHICLE_COLORS, cycleKeyFor, epochToLocalDate, epochToLocalTime,
  defaultVehicles, defaultCards, uid,
} from './domain.js';

export function detectImportFormat(textOrObj, filename = '') {
  if (typeof textOrObj === 'object' && textOrObj !== null) {
    if (textOrObj.app === 'Fuel & Card Tracker' && textOrObj.version === 2) return 'unified_v2';
    if (textOrObj.app === 'Fuel Tracker' || (Array.isArray(textOrObj.cards) && Array.isArray(textOrObj.transactions))) return 'fuel_tracker_v1';
    if (textOrObj.format === 'fuellog-backup' || (Array.isArray(textOrObj.vehicles) && Array.isArray(textOrObj.fuelEntries))) return 'fuel_log_json';
    if (textOrObj.data) return detectImportFormat(textOrObj.data, filename);
    return 'unknown';
  }
  const str = String(textOrObj || '').replace(/^\ufeff/, '').trim();
  if (!str) return 'unknown';
  if (str.startsWith('{') || str.startsWith('[')) {
    try {
      return detectImportFormat(JSON.parse(str), filename);
    } catch { return 'unknown'; }
  }
  const firstLine = str.split(/\r?\n/)[0].toLowerCase();
  if (firstLine.includes('odometer_km') && firstLine.includes('tank_full')) return 'fuel_log_refuels_csv';
  if (firstLine.includes('vehicle') && firstLine.includes('category') && firstLine.includes('odometer_km')) return 'fuel_log_expenses_csv';
  if (firstLine.includes('credit card') && firstLine.includes('reward eligible')) return 'fuel_tracker_csv';
  if (firstLine.includes(',') && firstLine.split(',').length >= 3) return 'generic_csv';
  return 'unknown';
}

export function parseCsvRows(text) {
  const clean = String(text || '').replace(/^\ufeff/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && clean[i + 1] === '\n') i++;
        row.push(cell);
        if (row.some(c => c.trim() !== '')) rows.push(row);
        row = []; cell = '';
      } else cell += ch;
    }
  }
  row.push(cell);
  if (row.some(c => c.trim() !== '')) rows.push(row);
  if (!rows.length) return { headers: [], records: [] };
  const headers = rows[0].map(h => h.trim());
  const records = rows.slice(1).map(cols => {
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = (cols[idx] ?? '').trim(); });
    return obj;
  });
  return { headers, records };
}

function matchOrCreateVehicle(name, existingVehicles, workingMap) {
  const clean = String(name || 'Unknown Vehicle').trim() || 'Unknown Vehicle';
  const key = clean.toLowerCase();
  if (workingMap.has(key)) return workingMap.get(key);
  const found = existingVehicles.find(v =>
    v.name.toLowerCase() === key || (v.legacyName && v.legacyName.toLowerCase() === key)
  );
  if (found) {
    workingMap.set(key, found);
    return found;
  }
  const now = new Date().toISOString();
  const created = {
    id: `veh_${key.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || uid('v')}`,
    name: clean,
    legacyName: clean,
    type: 'Car',
    fuelType: 'Petrol',
    secondFuel: null,
    currentOdometer: 0,
    startOdometer: 0,
    tankCapacityL: null,
    reserveL: null,
    cngCapacityKg: null,
    color: VEHICLE_COLORS[(existingVehicles.length + workingMap.size) % VEHICLE_COLORS.length],
    archived: false,
    createdAt: now,
    updatedAt: now,
  };
  workingMap.set(key, created);
  return created;
}

/**
 * Converts a Fuel Tracker v1 state object (or `{ app:'Fuel Tracker', data: state }` envelope)
 * into normalized v2 records. Preserves exact IDs, billing cycles (12 & 23), openingPoints,
 * paymentMode (POS / UPI / OTHER / ''), and creates 1:1 linked fuelRefills with odometer:null,
 * litres:null so legacy entries never corrupt mileage stats.
 */
export function parseFuelTrackerV1(input, existingVehicles = defaultVehicles(), existingCards = defaultCards()) {
  const raw = input?.data || input || {};
  const now = new Date().toISOString();
  const incomingCards = Array.isArray(raw.cards) && raw.cards.length ? raw.cards : defaultCards();
  const creditCards = incomingCards.map(c => {
    const startDay = c.id === 'card_richa' && (!Number(c.cycleStartDay) || Number(c.cycleStartDay) === 12)
      ? 23
      : (Number(c.cycleStartDay) || 12);
    const statementDay = startDay === 1 ? 28 : startDay - 1;
    return {
      id: c.id,
      name: c.name || c.id,
      type: c.type || 'SBI BPCL Octane',
      issuer: 'SBI Card',
      budget: Number(c.budget) || 10000,
      cycleStartDay: startDay,
      statementDay,
      dueDayOffset: 20,
      plannedTxns: Number(c.plannedTxns) || 3,
      openingPoints: Math.max(0, Math.floor(Number(c.openingPoints) || 0)),
      rewardProfile: { ...REWARD_RULES },
      active: true,
      createdAt: now,
      updatedAt: now,
    };
  });
  const cardById = new Map(creditCards.map(c => [c.id, c]));
  existingCards.forEach(c => { if (!cardById.has(c.id)) cardById.set(c.id, c); });

  const vehMap = new Map();
  const newVehicles = [];
  const rawTxns = Array.isArray(raw.transactions) ? raw.transactions : [];
  const cardTransactions = [];
  const fuelRefills = [];

  for (const t of rawTxns) {
    if (!t || !t.date) continue;
    const veh = matchOrCreateVehicle(t.vehicle || 'Fronx', existingVehicles, vehMap);
    if (!existingVehicles.some(v => v.id === veh.id) && !newVehicles.some(v => v.id === veh.id)) {
      newVehicles.push(veh);
    }
    const txnId = t.id || uid('txn');
    const refId = `ref_ft_${txnId}`;
    const card = cardById.get(t.cardId);
    const amount = Number(t.amount) || 0;
    const paymentMode = t.paymentMode ?? '';
    const station = t.station || 'BPCL';

    cardTransactions.push({
      id: txnId,
      cardId: t.cardId || creditCards[0]?.id || 'card_himanshu',
      date: t.date,
      amount,
      kind: 'fuel',
      description: `${station} · ${veh.name}`,
      merchant: station,
      station,
      category: 'Fuel',
      paymentMode,
      cycleStart: cycleKeyFor(t.date, card),
      vehicleId: veh.id,
      linkedFuelRefillId: refId,
      linkedExpenseId: null,
      notes: t.notes || '',
      source: 'fuel_tracker_v1',
      createdAt: now,
      updatedAt: now,
    });

    fuelRefills.push({
      id: refId,
      vehicleId: veh.id,
      date: t.date,
      time: '',
      odometer: null,
      litres: null,
      fuelUnit: 'L',
      fuelSubtype: veh.fuelType === 'Diesel' ? 'Diesel' : veh.fuelType === 'CNG' ? 'CNG' : 'Petrol',
      totalAmount: amount,
      pricePerLitre: null,
      isTankFull: false,
      isFuelLightOn: false,
      missedBefore: false,
      station,
      location: '',
      paymentMethod: 'credit_card',
      cardId: t.cardId || creditCards[0]?.id || 'card_himanshu',
      cardPaymentMode: paymentMode,
      linkedCardTxnId: txnId,
      notes: t.notes || '',
      receiptId: null,
      source: 'fuel_tracker_v1',
      createdAt: now,
      updatedAt: now,
    });
  }

  const rewardRedemptions = (Array.isArray(raw.redemptions) ? raw.redemptions : []).map(r => ({
    id: r.id || uid('red'),
    cardId: r.cardId,
    points: Math.max(0, Math.floor(Number(r.points) || 0)),
    date: r.date,
    value: Number(r.value) || 0,
    source: 'fuel_tracker_v1',
  }));

  return {
    sourceLabel: 'Fuel Tracker v1',
    vehicles: newVehicles,
    creditCards,
    fuelRefills,
    cardTransactions,
    rewardRedemptions,
    vehicleExpenses: [],
    reminders: [],
    vehicleDocuments: [],
    cardStatements: [],
  };
}

/**
 * Parses a Fuel Log backup JSON (`format: "fuellog-backup"`, schema 2 or 3).
 * Skips soft-deleted rows (`deletedAt != null`). Defaults refills to paymentMethod: 'other'
 * so they never create phantom credit-card transactions.
 */
export function parseFuelLogBackup(raw, existingVehicles = []) {
  if (!raw || (raw.format && raw.format !== 'fuellog-backup')) {
    throw new Error('This file is not a valid Fuel Log backup JSON.');
  }
  const mapVehType = t => ({ CAR: 'Car', SCOOTER: 'Scooter', BIKE: 'Bike', OTHER: 'Other' }[String(t || '').toUpperCase()] || 'Car');
  const mapFuel = f => ({ PETROL: 'Petrol', DIESEL: 'Diesel', CNG: 'CNG' }[String(f || '').toUpperCase()] || 'Petrol');
  const mapExpCat = c => ({
    SERVICE: 'Servicing', REPAIR: 'Repairs', PARTS: 'Parts', TYRES: 'Tyres',
    WASH: 'Wash', INSURANCE: 'Insurance', PUC: 'PUC', PARKING_TOLL: 'Parking / Toll', OTHER: 'Other',
  }[String(c || '').toUpperCase()] || 'Other');
  const mapDocType = d => ({
    INSURANCE: 'Insurance', PUC: 'PUC', REGISTRATION: 'Registration (RC)',
    FITNESS: 'Fitness', LICENCE: 'Driving licence', OTHER: 'Other',
  }[String(d || '').toUpperCase()] || 'Other');

  const idRemap = new Map();
  const vehicles = [];
  for (const v of (raw.vehicles || [])) {
    if (v.deletedAt != null) continue;
    const match = existingVehicles.find(ev =>
      ev.id === v.id || ev.name.toLowerCase() === String(v.name || '').trim().toLowerCase()
    );
    const targetId = match ? match.id : v.id;
    idRemap.set(v.id, targetId);
    const isDual = Boolean(v.secondFuel);
    vehicles.push({
      id: targetId,
      name: v.name || 'Vehicle',
      legacyName: v.name || '',
      type: mapVehType(v.type),
      fuelType: isDual ? 'Petrol + CNG' : mapFuel(v.fuelType),
      secondFuel: isDual ? mapFuel(v.secondFuel) : null,
      currentOdometer: Number(v.startOdometer) || 0,
      startOdometer: Number(v.startOdometer) || 0,
      tankCapacityL: v.tankCapacityL ?? null,
      reserveL: v.reserveL ?? null,
      cngCapacityKg: v.cngCapacityKg ?? null,
      color: VEHICLE_COLORS[(Number(v.colorIndex) || 0) % VEHICLE_COLORS.length],
      archived: Boolean(v.archived),
      source: 'fuel_log',
      createdAt: v.createdAt ? new Date(v.createdAt).toISOString() : new Date().toISOString(),
      updatedAt: v.updatedAt ? new Date(v.updatedAt).toISOString() : new Date().toISOString(),
    });
  }

  const mapVid = id => idRemap.get(id) || id;

  const fuelRefills = (raw.fuelEntries || [])
    .filter(e => e.deletedAt == null)
    .map(e => {
      const fSub = e.fuel ? mapFuel(e.fuel) : null;
      const veh = vehicles.find(v => v.id === mapVid(e.vehicleId));
      const actualFuel = fSub || (veh?.fuelType === 'CNG' ? 'CNG' : veh?.fuelType === 'Diesel' ? 'Diesel' : 'Petrol');
      return {
        id: e.id || uid('ref'),
        vehicleId: mapVid(e.vehicleId),
        date: epochToLocalDate(e.dateTime),
        time: epochToLocalTime(e.dateTime),
        odometer: Number.isFinite(Number(e.odometer)) ? Number(e.odometer) : null,
        litres: Number.isFinite(Number(e.litres)) ? Number(e.litres) : null,
        fuelUnit: actualFuel === 'CNG' ? 'kg' : 'L',
        fuelSubtype: actualFuel,
        totalAmount: Number(e.amount) || 0,
        pricePerLitre: Number(e.pricePerUnit) || null,
        isTankFull: Boolean(e.isTankFull),
        isFuelLightOn: Boolean(e.isFuelLightOn),
        missedBefore: Boolean(e.missedBefore),
        station: e.station || '',
        location: '',
        paymentMethod: 'other',
        cardId: null,
        cardPaymentMode: null,
        linkedCardTxnId: null,
        notes: e.note || '',
        receiptId: null,
        source: 'fuel_log',
        createdAt: e.createdAt ? new Date(e.createdAt).toISOString() : new Date().toISOString(),
        updatedAt: e.updatedAt ? new Date(e.updatedAt).toISOString() : new Date().toISOString(),
      };
    });

  // Update vehicle currentOdometer from imported entries
  for (const v of vehicles) {
    const maxOdo = fuelRefills
      .filter(r => r.vehicleId === v.id && r.odometer)
      .reduce((m, r) => Math.max(m, r.odometer), v.currentOdometer || 0);
    v.currentOdometer = maxOdo;
  }

  const vehicleExpenses = (raw.expenses || [])
    .filter(e => e.deletedAt == null)
    .map(e => ({
      id: e.id || uid('exp'),
      vehicleId: mapVid(e.vehicleId),
      date: epochToLocalDate(e.date),
      odometer: e.odometer != null ? Number(e.odometer) : null,
      category: mapExpCat(e.category),
      amount: Number(e.amount) || 0,
      vendor: '',
      paymentMethod: 'other',
      cardId: null,
      linkedCardTxnId: null,
      notes: e.note || '',
      receiptId: null,
      source: 'fuel_log',
      createdAt: e.createdAt ? new Date(e.createdAt).toISOString() : new Date().toISOString(),
      updatedAt: e.updatedAt ? new Date(e.updatedAt).toISOString() : new Date().toISOString(),
    }));

  const reminders = (raw.reminders || [])
    .filter(r => r.deletedAt == null)
    .map(r => ({
      id: r.id || uid('rem'),
      vehicleId: mapVid(r.vehicleId),
      type: 'Maintenance',
      title: r.title || 'Maintenance reminder',
      intervalKm: r.intervalKm ?? null,
      intervalMonths: r.intervalMonths ?? null,
      lastDoneOdometer: Number(r.lastDoneOdometer) || 0,
      lastDoneDate: r.lastDoneDate ? epochToLocalDate(r.lastDoneDate) : '',
      dueDate: '',
      dueOdometer: null,
      status: 'active',
      notes: '',
      source: 'fuel_log',
      createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : new Date().toISOString(),
      updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : new Date().toISOString(),
    }));

  const vehicleDocuments = (raw.documents || [])
    .filter(d => d.deletedAt == null)
    .map(d => ({
      id: d.id || uid('doc'),
      vehicleId: mapVid(d.vehicleId),
      type: mapDocType(d.type),
      customName: d.customName || '',
      expiryDate: d.expiryDate ? epochToLocalDate(d.expiryDate) : '',
      notes: d.note || '',
      source: 'fuel_log',
      createdAt: d.createdAt ? new Date(d.createdAt).toISOString() : new Date().toISOString(),
      updatedAt: d.updatedAt ? new Date(d.updatedAt).toISOString() : new Date().toISOString(),
    }));

  return {
    sourceLabel: 'Fuel Log Backup',
    vehicles,
    creditCards: [],
    fuelRefills,
    cardTransactions: [],
    rewardRedemptions: [],
    vehicleExpenses,
    reminders,
    vehicleDocuments,
    cardStatements: [],
  };
}

export function parseFuelLogRefuelsCsv(csvText, existingVehicles = []) {
  const { records } = parseCsvRows(csvText);
  const vehMap = new Map();
  const newVehicles = [];
  const fuelRefills = [];

  for (const r of records) {
    if (!r.date) continue;
    const veh = matchOrCreateVehicle(r.vehicle || 'Vehicle', existingVehicles, vehMap);
    if (!existingVehicles.some(v => v.id === veh.id) && !newVehicles.some(v => v.id === veh.id)) {
      newVehicles.push(veh);
    }
    const fuel = (r.fuel || '').toLowerCase() === 'cng' ? 'CNG'
      : (r.fuel || '').toLowerCase() === 'diesel' ? 'Diesel' : 'Petrol';
    const qty = Number(r.litres);
    const amt = Number(r.amount);
    const odo = Number(r.odometer_km);
    const ppl = Number(r.price_per_litre);
    fuelRefills.push({
      id: `ref_csv_${r.date}_${r.odometer_km}_${amt}`.replace(/[^a-zA-Z0-9_]/g, ''),
      vehicleId: veh.id,
      date: r.date,
      time: r.time || '',
      odometer: Number.isFinite(odo) && odo > 0 ? odo : null,
      litres: Number.isFinite(qty) && qty > 0 ? qty : null,
      fuelUnit: fuel === 'CNG' ? 'kg' : 'L',
      fuelSubtype: fuel,
      totalAmount: Number.isFinite(amt) ? amt : 0,
      pricePerLitre: Number.isFinite(ppl) && ppl > 0 ? ppl : (qty > 0 ? Math.round((amt / qty) * 100) / 100 : null),
      isTankFull: /^yes|true|1$/i.test(r.tank_full || ''),
      isFuelLightOn: /^yes|true|1$/i.test(r.fuel_light_on || ''),
      missedBefore: false,
      station: r.petrol_pump || '',
      location: '',
      paymentMethod: 'other',
      cardId: null,
      cardPaymentMode: null,
      linkedCardTxnId: null,
      notes: r.note || '',
      receiptId: null,
      source: 'fuel_log_csv',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  return {
    sourceLabel: 'Fuel Log Refuels CSV',
    vehicles: newVehicles, creditCards: [], fuelRefills, cardTransactions: [],
    rewardRedemptions: [], vehicleExpenses: [], reminders: [], vehicleDocuments: [], cardStatements: [],
  };
}

export function parseFuelLogExpensesCsv(csvText, existingVehicles = []) {
  const { records } = parseCsvRows(csvText);
  const vehMap = new Map();
  const newVehicles = [];
  const vehicleExpenses = [];

  for (const r of records) {
    if (!r.date) continue;
    const veh = matchOrCreateVehicle(r.vehicle || 'Vehicle', existingVehicles, vehMap);
    if (!existingVehicles.some(v => v.id === veh.id) && !newVehicles.some(v => v.id === veh.id)) {
      newVehicles.push(veh);
    }
    const amt = Number(r.amount) || 0;
    const odo = Number(r.odometer_km);
    vehicleExpenses.push({
      id: `exp_csv_${r.date}_${r.category}_${amt}`.replace(/[^a-zA-Z0-9_]/g, ''),
      vehicleId: veh.id,
      date: r.date,
      odometer: Number.isFinite(odo) && odo > 0 ? odo : null,
      category: r.category || 'Other',
      amount: amt,
      vendor: '',
      paymentMethod: 'other',
      cardId: null,
      linkedCardTxnId: null,
      notes: r.note || '',
      receiptId: null,
      source: 'fuel_log_csv',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  return {
    sourceLabel: 'Fuel Log Expenses CSV',
    vehicles: newVehicles, creditCards: [], fuelRefills: [], cardTransactions: [],
    rewardRedemptions: [], vehicleExpenses, reminders: [], vehicleDocuments: [], cardStatements: [],
  };
}

/**
 * Computes a safe merge preview and write payload. Never silently overwrites existing records.
 */
export function buildImportPreview(incoming, existing, mode = 'merge') {
  const storeKeys = [
    'vehicles', 'creditCards', 'fuelRefills', 'cardTransactions',
    'cardStatements', 'rewardRedemptions', 'vehicleExpenses', 'reminders', 'vehicleDocuments',
  ];
  const summary = {};
  const puts = {};

  for (const key of storeKeys) {
    const inc = Array.isArray(incoming[key]) ? incoming[key] : [];
    const ex = Array.isArray(existing[key]) ? existing[key] : [];
    const exIds = new Set(ex.map(x => x.id));
    let added = 0;
    let skipped = 0;
    let possibleDup = 0;

    if (mode === 'replace') {
      puts[key] = inc;
      added = inc.length;
    } else {
      const toWrite = [];
      for (const item of inc) {
        if (exIds.has(item.id)) {
          skipped++;
          continue;
        }
        // Heuristic duplicate check for refills / card transactions (same date + amount + entity)
        if (key === 'fuelRefills') {
          const dup = ex.some(e => e.date === item.date && Math.abs((e.totalAmount || 0) - (item.totalAmount || 0)) < 0.01 && e.vehicleId === item.vehicleId);
          if (dup) possibleDup++;
        } else if (key === 'cardTransactions') {
          const dup = ex.some(e => e.date === item.date && Math.abs((e.amount || 0) - (item.amount || 0)) < 0.01 && e.cardId === item.cardId);
          if (dup) possibleDup++;
        }
        toWrite.push(item);
        added++;
      }
      puts[key] = toWrite;
    }
    if (inc.length || ex.length) {
      summary[key] = { incoming: inc.length, added, skipped, possibleDup };
    }
  }
  return { mode, sourceLabel: incoming.sourceLabel || 'Backup', summary, puts };
}
