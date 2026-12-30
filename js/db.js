/**
 * Fuel & Card Tracker — IndexedDB Layer (FuelAndCardDB_v2)
 * Guarantees:
 *  - Single-source-of-truth atomic linking between fuelRefills <-> cardTransactions
 *  - Never touches, modifies, or deletes legacy FuelTrackerDB_v1 (readonly detection only)
 *  - Receipts stored separately as compressed Blobs for fast list queries
 */
import {
  defaultVehicles, defaultCards, defaultSettings,
  cycleKeyFor, uid, todayISO,
} from './domain.js';

export const DB_NAME = 'FuelAndCardDB_v2';
export const DB_VERSION = 1;
export const LEGACY_DB_NAME = 'FuelTrackerDB_v1';

export const STORES = [
  'meta',
  'vehicles',
  'creditCards',
  'fuelRefills',
  'cardTransactions',
  'cardStatements',
  'rewardRedemptions',
  'vehicleExpenses',
  'reminders',
  'vehicleDocuments',
  'receipts',
];

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB is unavailable in this browser.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('vehicles')) {
        const s = db.createObjectStore('vehicles', { keyPath: 'id' });
        s.createIndex('archived', 'archived', { unique: false });
      }
      if (!db.objectStoreNames.contains('creditCards')) db.createObjectStore('creditCards', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('fuelRefills')) {
        const s = db.createObjectStore('fuelRefills', { keyPath: 'id' });
        s.createIndex('vehicleId', 'vehicleId', { unique: false });
        s.createIndex('date', 'date', { unique: false });
        s.createIndex('cardId', 'cardId', { unique: false });
        s.createIndex('linkedCardTxnId', 'linkedCardTxnId', { unique: false });
      }
      if (!db.objectStoreNames.contains('cardTransactions')) {
        const s = db.createObjectStore('cardTransactions', { keyPath: 'id' });
        s.createIndex('cardId', 'cardId', { unique: false });
        s.createIndex('date', 'date', { unique: false });
        s.createIndex('cycleStart', 'cycleStart', { unique: false });
        s.createIndex('kind', 'kind', { unique: false });
        s.createIndex('linkedFuelRefillId', 'linkedFuelRefillId', { unique: false });
      }
      if (!db.objectStoreNames.contains('cardStatements')) {
        const s = db.createObjectStore('cardStatements', { keyPath: 'id' });
        s.createIndex('cardId', 'cardId', { unique: false });
        s.createIndex('cycleStart', 'cycleStart', { unique: false });
      }
      if (!db.objectStoreNames.contains('rewardRedemptions')) {
        const s = db.createObjectStore('rewardRedemptions', { keyPath: 'id' });
        s.createIndex('cardId', 'cardId', { unique: false });
        s.createIndex('date', 'date', { unique: false });
      }
      if (!db.objectStoreNames.contains('vehicleExpenses')) {
        const s = db.createObjectStore('vehicleExpenses', { keyPath: 'id' });
        s.createIndex('vehicleId', 'vehicleId', { unique: false });
        s.createIndex('date', 'date', { unique: false });
        s.createIndex('category', 'category', { unique: false });
      }
      if (!db.objectStoreNames.contains('reminders')) {
        const s = db.createObjectStore('reminders', { keyPath: 'id' });
        s.createIndex('vehicleId', 'vehicleId', { unique: false });
        s.createIndex('status', 'status', { unique: false });
      }
      if (!db.objectStoreNames.contains('vehicleDocuments')) {
        const s = db.createObjectStore('vehicleDocuments', { keyPath: 'id' });
        s.createIndex('vehicleId', 'vehicleId', { unique: false });
        s.createIndex('expiryDate', 'expiryDate', { unique: false });
      }
      if (!db.objectStoreNames.contains('receipts')) db.createObjectStore('receipts', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

function reqPromise(req) {
  return new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

function txDone(tx) {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error || new Error('Transaction failed'));
    tx.onabort = () => rej(tx.error || new Error('Transaction aborted'));
  });
}

export async function getAll(storeName) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readonly');
  return reqPromise(tx.objectStore(storeName).getAll());
}

export async function getOne(storeName, key) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readonly');
  return reqPromise(tx.objectStore(storeName).get(key));
}

export async function putOne(storeName, value) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).put(value);
  await txDone(tx);
  return value;
}

export async function deleteOne(storeName, key) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).delete(key);
  await txDone(tx);
}

export async function loadSnapshot({ includeReceipts = false } = {}) {
  const db = await openDB();
  const names = STORES.filter(s => includeReceipts || s !== 'receipts');
  const tx = db.transaction(names, 'readonly');
  const entries = await Promise.all(names.map(async n => [n, await reqPromise(tx.objectStore(n).getAll())]));
  const map = Object.fromEntries(entries);
  const metaMap = Object.fromEntries((map.meta || []).map(m => [m.key, m.value]));
  return {
    settings: { ...defaultSettings(), ...(metaMap.settings || {}) },
    migrations: metaMap.migrations || [],
    vehicles: map.vehicles || [],
    creditCards: map.creditCards || [],
    fuelRefills: map.fuelRefills || [],
    cardTransactions: map.cardTransactions || [],
    cardStatements: map.cardStatements || [],
    rewardRedemptions: map.rewardRedemptions || [],
    vehicleExpenses: map.vehicleExpenses || [],
    reminders: map.reminders || [],
    vehicleDocuments: map.vehicleDocuments || [],
    receipts: map.receipts || [],
  };
}

export async function saveSettings(partial) {
  const cur = await getOne('meta', 'settings');
  const next = { ...defaultSettings(), ...(cur?.value || {}), ...partial };
  await putOne('meta', { key: 'settings', value: next });
  return next;
}

export async function recordMigration(entry) {
  const cur = await getOne('meta', 'migrations');
  const list = Array.isArray(cur?.value) ? cur.value : [];
  list.push(entry);
  await putOne('meta', { key: 'migrations', value: list });
}

export async function ensureDefaults() {
  const db = await openDB();
  const [vehicles, cards, settings] = await Promise.all([
    getAll('vehicles'),
    getAll('creditCards'),
    getOne('meta', 'settings'),
  ]);
  const tx = db.transaction(['vehicles', 'creditCards', 'meta'], 'readwrite');
  if (!vehicles.length) {
    for (const v of defaultVehicles()) tx.objectStore('vehicles').put(v);
  }
  if (!cards.length) {
    for (const c of defaultCards()) tx.objectStore('creditCards').put(c);
  }
  if (!settings) {
    tx.objectStore('meta').put({ key: 'settings', value: defaultSettings() });
    tx.objectStore('meta').put({ key: 'schemaVersion', value: 2 });
  }
  await txDone(tx);
}

// ── Atomic Single-Source-of-Truth Refill <-> Card Transaction Operations ────

/**
 * Saves a fuel refill and keeps its linked credit-card transaction OR reward-points redemption in strict 1:1 sync.
 * - Credit card payment => creates/updates EXACTLY ONE linked cardTransaction.
 * - Reward points redemption => creates/updates EXACTLY ONE linked rewardRedemption and ZERO cardTransactions.
 * - Cash / UPI / Debit / Other => creates ZERO cardTransactions and ZERO redemptions.
 */
export async function saveFuelRefillAtomic(refillInput) {
  const db = await openDB();
  const now = new Date().toISOString();
  const tx = db.transaction(['fuelRefills', 'cardTransactions', 'rewardRedemptions', 'vehicles', 'creditCards'], 'readwrite');
  const refStore = tx.objectStore('fuelRefills');
  const cardTxnStore = tx.objectStore('cardTransactions');
  const redStore = tx.objectStore('rewardRedemptions');
  const vehStore = tx.objectStore('vehicles');
  const cardStore = tx.objectStore('creditCards');

  const id = refillInput.id || uid('ref');
  const existing = await reqPromise(refStore.get(id));
  const vehicle = await reqPromise(vehStore.get(refillInput.vehicleId));
  const totalAmount = Number(refillInput.totalAmount) || 0;
  const litres = refillInput.litres === '' || refillInput.litres == null ? null : Number(refillInput.litres);
  const pricePerLitre = (litres && litres > 0 && totalAmount > 0)
    ? Math.round((totalAmount / litres) * 100) / 100
    : (refillInput.pricePerLitre ? Number(refillInput.pricePerLitre) : null);
  const odometer = refillInput.odometer === '' || refillInput.odometer == null ? null : Number(refillInput.odometer);

  const isCard = refillInput.paymentMethod === 'credit_card' && Boolean(refillInput.cardId);
  const isPoints = refillInput.paymentMethod === 'reward_points' && Boolean(refillInput.cardId);
  const pointsRedeemed = isPoints ? Math.max(0, Math.floor(Number(refillInput.pointsRedeemed) || 0)) : 0;
  let linkedCardTxnId = existing?.linkedCardTxnId || refillInput.linkedCardTxnId || null;
  let linkedRedemptionId = existing?.linkedRedemptionId || refillInput.linkedRedemptionId || null;

  if (isCard) {
    const card = await reqPromise(cardStore.get(refillInput.cardId));
    if (!linkedCardTxnId) linkedCardTxnId = uid('txn');
    const existingTxn = await reqPromise(cardTxnStore.get(linkedCardTxnId));
    const cardTxn = {
      ...(existingTxn || {}),
      id: linkedCardTxnId,
      cardId: refillInput.cardId,
      date: refillInput.date,
      amount: totalAmount,
      kind: 'fuel',
      description: `${refillInput.station || 'Fuel'} · ${vehicle?.name || 'Vehicle'}`,
      merchant: refillInput.station || 'BPCL',
      station: refillInput.station || 'BPCL',
      category: 'Fuel',
      paymentMode: refillInput.cardPaymentMode || 'POS',
      cycleStart: cycleKeyFor(refillInput.date, card),
      vehicleId: refillInput.vehicleId,
      linkedFuelRefillId: id,
      linkedExpenseId: null,
      notes: refillInput.notes || '',
      source: existingTxn?.source || refillInput.source || 'manual',
      createdAt: existingTxn?.createdAt || now,
      updatedAt: now,
    };
    cardTxnStore.put(cardTxn);
  } else if (linkedCardTxnId) {
    // Switched away from credit card: remove the old linked card transaction if it points back to this refill
    const oldTxn = await reqPromise(cardTxnStore.get(linkedCardTxnId));
    if (oldTxn && oldTxn.linkedFuelRefillId === id) {
      cardTxnStore.delete(linkedCardTxnId);
    }
    linkedCardTxnId = null;
  }

  if (isPoints && pointsRedeemed > 0) {
    if (!linkedRedemptionId) linkedRedemptionId = uid('red');
    const existingRed = await reqPromise(redStore.get(linkedRedemptionId));
    redStore.put({
      ...(existingRed || {}),
      id: linkedRedemptionId,
      cardId: refillInput.cardId,
      points: pointsRedeemed,
      date: refillInput.date,
      value: totalAmount,
      vehicleId: refillInput.vehicleId,
      station: refillInput.station || 'BPCL',
      notes: refillInput.notes || '',
      linkedFuelRefillId: id,
      createdAt: existingRed?.createdAt || now,
      updatedAt: now,
    });
  } else if (linkedRedemptionId) {
    const oldRed = await reqPromise(redStore.get(linkedRedemptionId));
    if (oldRed && oldRed.linkedFuelRefillId === id) {
      redStore.delete(linkedRedemptionId);
    }
    linkedRedemptionId = null;
  }

  const refill = {
    ...(existing || {}),
    id,
    vehicleId: refillInput.vehicleId,
    date: refillInput.date,
    time: refillInput.time || '',
    odometer,
    litres,
    fuelUnit: refillInput.fuelUnit || (refillInput.fuelSubtype === 'CNG' ? 'kg' : 'L'),
    fuelSubtype: refillInput.fuelSubtype || (vehicle?.fuelType === 'Diesel' ? 'Diesel' : vehicle?.fuelType === 'CNG' ? 'CNG' : 'Petrol'),
    totalAmount,
    pricePerLitre,
    isTankFull: Boolean(refillInput.isTankFull),
    isFuelLightOn: Boolean(refillInput.isFuelLightOn),
    missedBefore: Boolean(refillInput.missedBefore),
    station: refillInput.station || '',
    location: refillInput.location || '',
    paymentMethod: refillInput.paymentMethod || 'cash',
    cardId: (isCard || isPoints) ? refillInput.cardId : null,
    cardPaymentMode: isCard ? (refillInput.cardPaymentMode || 'POS') : null,
    pointsRedeemed: isPoints ? pointsRedeemed : 0,
    linkedCardTxnId,
    linkedRedemptionId,
    notes: refillInput.notes || '',
    receiptId: refillInput.receiptId !== undefined ? refillInput.receiptId : (existing?.receiptId || null),
    source: existing?.source || refillInput.source || 'manual',
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  refStore.put(refill);

  // Sync vehicle's current odometer if refill reading is higher
  if (vehicle && odometer && odometer > (Number(vehicle.currentOdometer) || 0)) {
    vehicle.currentOdometer = odometer;
    vehicle.updatedAt = now;
    vehStore.put(vehicle);
  }

  await txDone(tx);
  return refill;
}

/**
 * Deletes a fuel refill. Only deletes its specifically linked card transaction or
 * reward redemption if opted in; NEVER touches unrelated records.
 */
export async function deleteFuelRefillAtomic(refillId, { deleteLinkedCardTxn = true, deleteLinkedRedemption = true } = {}) {
  const db = await openDB();
  const tx = db.transaction(['fuelRefills', 'cardTransactions', 'rewardRedemptions', 'receipts'], 'readwrite');
  const refStore = tx.objectStore('fuelRefills');
  const cardTxnStore = tx.objectStore('cardTransactions');
  const redStore = tx.objectStore('rewardRedemptions');
  const rcptStore = tx.objectStore('receipts');

  const refill = await reqPromise(refStore.get(refillId));
  if (!refill) return;

  if (refill.linkedCardTxnId) {
    const linked = await reqPromise(cardTxnStore.get(refill.linkedCardTxnId));
    if (linked && linked.linkedFuelRefillId === refillId) {
      if (deleteLinkedCardTxn) {
        cardTxnStore.delete(linked.id);
      } else {
        linked.linkedFuelRefillId = null;
        cardTxnStore.put(linked);
      }
    }
  }
  if (refill.linkedRedemptionId) {
    const linkedRed = await reqPromise(redStore.get(refill.linkedRedemptionId));
    if (linkedRed && linkedRed.linkedFuelRefillId === refillId) {
      if (deleteLinkedRedemption) {
        redStore.delete(linkedRed.id);
      } else {
        linkedRed.linkedFuelRefillId = null;
        redStore.put(linkedRed);
      }
    }
  }
  if (refill.receiptId) rcptStore.delete(refill.receiptId);
  refStore.delete(refillId);
  await txDone(tx);
}

/**
 * Deletes a reward-points redemption and optionally deletes its linked Fuel Log refill.
 */
export async function deleteRedemptionAtomic(redemptionId, { deleteLinkedRefill = true } = {}) {
  const db = await openDB();
  const tx = db.transaction(['rewardRedemptions', 'fuelRefills', 'receipts'], 'readwrite');
  const redStore = tx.objectStore('rewardRedemptions');
  const refStore = tx.objectStore('fuelRefills');
  const rcptStore = tx.objectStore('receipts');

  const red = await reqPromise(redStore.get(redemptionId));
  if (!red) return;
  if (red.linkedFuelRefillId) {
    const ref = await reqPromise(refStore.get(red.linkedFuelRefillId));
    if (ref && ref.linkedRedemptionId === redemptionId) {
      if (deleteLinkedRefill) {
        if (ref.receiptId) rcptStore.delete(ref.receiptId);
        refStore.delete(ref.id);
      } else {
        ref.linkedRedemptionId = null;
        refStore.put(ref);
      }
    }
  }
  redStore.delete(redemptionId);
  await txDone(tx);
}

/**
 * Saves a credit card transaction from the Credit Cards / Transactions view.
 * If kind === 'fuel' and a vehicleId is selected, atomically creates or updates
 * the SINGLE linked fuelRefill record so no duplicate refill is ever created.
 */
export async function saveCardTransactionAtomic(txnInput, fuelDetails = null) {
  const db = await openDB();
  const now = new Date().toISOString();
  const tx = db.transaction(['cardTransactions', 'fuelRefills', 'creditCards', 'vehicles'], 'readwrite');
  const cardTxnStore = tx.objectStore('cardTransactions');
  const refStore = tx.objectStore('fuelRefills');
  const cardStore = tx.objectStore('creditCards');
  const vehStore = tx.objectStore('vehicles');

  const id = txnInput.id || uid('txn');
  const existing = await reqPromise(cardTxnStore.get(id));
  const card = await reqPromise(cardStore.get(txnInput.cardId));
  const kind = txnInput.kind || 'fuel';
  const amount = Number(txnInput.amount) || 0;
  let linkedFuelRefillId = existing?.linkedFuelRefillId || txnInput.linkedFuelRefillId || null;
  let vehicle = txnInput.vehicleId ? await reqPromise(vehStore.get(txnInput.vehicleId)) : null;

  if (kind === 'fuel' && txnInput.vehicleId && (fuelDetails?.syncRefill !== false)) {
    if (!linkedFuelRefillId) linkedFuelRefillId = uid('ref');
    const existingRef = await reqPromise(refStore.get(linkedFuelRefillId));
    const litres = fuelDetails?.litres !== undefined
      ? (fuelDetails.litres === '' || fuelDetails.litres == null ? null : Number(fuelDetails.litres))
      : (existingRef?.litres ?? null);
    const odometer = fuelDetails?.odometer !== undefined
      ? (fuelDetails.odometer === '' || fuelDetails.odometer == null ? null : Number(fuelDetails.odometer))
      : (existingRef?.odometer ?? null);
    const refill = {
      ...(existingRef || {}),
      id: linkedFuelRefillId,
      vehicleId: txnInput.vehicleId,
      date: txnInput.date,
      time: fuelDetails?.time ?? existingRef?.time ?? '',
      odometer,
      litres,
      fuelUnit: fuelDetails?.fuelUnit || existingRef?.fuelUnit || (vehicle?.fuelType === 'CNG' ? 'kg' : 'L'),
      fuelSubtype: fuelDetails?.fuelSubtype || existingRef?.fuelSubtype || (vehicle?.fuelType === 'Diesel' ? 'Diesel' : vehicle?.fuelType === 'CNG' ? 'CNG' : 'Petrol'),
      totalAmount: amount,
      pricePerLitre: (litres && litres > 0) ? Math.round((amount / litres) * 100) / 100 : (existingRef?.pricePerLitre ?? null),
      isTankFull: fuelDetails?.isTankFull ?? existingRef?.isTankFull ?? false,
      isFuelLightOn: fuelDetails?.isFuelLightOn ?? existingRef?.isFuelLightOn ?? false,
      missedBefore: fuelDetails?.missedBefore ?? existingRef?.missedBefore ?? false,
      station: txnInput.station || existingRef?.station || 'BPCL',
      location: fuelDetails?.location ?? existingRef?.location ?? '',
      paymentMethod: 'credit_card',
      cardId: txnInput.cardId,
      cardPaymentMode: txnInput.paymentMode || 'POS',
      linkedCardTxnId: id,
      notes: txnInput.notes || '',
      receiptId: existingRef?.receiptId || null,
      source: existingRef?.source || 'manual',
      createdAt: existingRef?.createdAt || now,
      updatedAt: now,
    };
    refStore.put(refill);
    if (vehicle && odometer && odometer > (Number(vehicle.currentOdometer) || 0)) {
      vehicle.currentOdometer = odometer;
      vehicle.updatedAt = now;
      vehStore.put(vehicle);
    }
  } else if (kind !== 'fuel' && linkedFuelRefillId) {
    // Changed from fuel to non-fuel: unlink cleanly (do not destroy user's refill log)
    const oldRef = await reqPromise(refStore.get(linkedFuelRefillId));
    if (oldRef && oldRef.linkedCardTxnId === id) {
      oldRef.linkedCardTxnId = null;
      refStore.put(oldRef);
    }
    linkedFuelRefillId = null;
  }

  const txn = {
    ...(existing || {}),
    id,
    cardId: txnInput.cardId,
    date: txnInput.date,
    amount,
    kind,
    description: txnInput.description || (kind === 'fuel'
      ? `${txnInput.station || 'Fuel'}${vehicle ? ' · ' + vehicle.name : ''}`
      : (txnInput.merchant || txnInput.category || 'Card purchase')),
    merchant: txnInput.merchant || txnInput.station || '',
    station: kind === 'fuel' ? (txnInput.station || 'BPCL') : '',
    category: kind === 'fuel' ? 'Fuel' : (txnInput.category || 'Other'),
    paymentMode: txnInput.paymentMode ?? (kind === 'fuel' ? 'POS' : 'OTHER'),
    cycleStart: cycleKeyFor(txnInput.date, card),
    vehicleId: kind === 'fuel' ? (txnInput.vehicleId || null) : (txnInput.vehicleId || null),
    linkedFuelRefillId,
    linkedExpenseId: existing?.linkedExpenseId || txnInput.linkedExpenseId || null,
    notes: txnInput.notes || '',
    source: existing?.source || 'manual',
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  cardTxnStore.put(txn);
  await txDone(tx);
  return txn;
}

export async function deleteCardTransactionAtomic(txnId, { deleteLinkedRefill = false } = {}) {
  const db = await openDB();
  const tx = db.transaction(['cardTransactions', 'fuelRefills', 'vehicleExpenses'], 'readwrite');
  const cardTxnStore = tx.objectStore('cardTransactions');
  const refStore = tx.objectStore('fuelRefills');
  const expStore = tx.objectStore('vehicleExpenses');

  const txn = await reqPromise(cardTxnStore.get(txnId));
  if (!txn) return;
  if (txn.linkedFuelRefillId) {
    const ref = await reqPromise(refStore.get(txn.linkedFuelRefillId));
    if (ref && ref.linkedCardTxnId === txnId) {
      if (deleteLinkedRefill) refStore.delete(ref.id);
      else {
        ref.linkedCardTxnId = null;
        refStore.put(ref);
      }
    }
  }
  if (txn.linkedExpenseId) {
    const exp = await reqPromise(expStore.get(txn.linkedExpenseId));
    if (exp && exp.linkedCardTxnId === txnId) {
      exp.linkedCardTxnId = null;
      expStore.put(exp);
    }
  }
  cardTxnStore.delete(txnId);
  await txDone(tx);
}

// ── Expenses with Optional Credit Card Link ──────────────────────────────────

export async function saveExpenseAtomic(expInput) {
  const db = await openDB();
  const now = new Date().toISOString();
  const tx = db.transaction(['vehicleExpenses', 'cardTransactions', 'creditCards', 'vehicles'], 'readwrite');
  const expStore = tx.objectStore('vehicleExpenses');
  const cardTxnStore = tx.objectStore('cardTransactions');
  const cardStore = tx.objectStore('creditCards');
  const vehStore = tx.objectStore('vehicles');

  const id = expInput.id || uid('exp');
  const existing = await reqPromise(expStore.get(id));
  const vehicle = await reqPromise(vehStore.get(expInput.vehicleId));
  const amount = Number(expInput.amount) || 0;
  const odo = expInput.odometer === '' || expInput.odometer == null ? null : Number(expInput.odometer);
  const isCard = expInput.paymentMethod === 'credit_card' && Boolean(expInput.cardId);
  let linkedCardTxnId = existing?.linkedCardTxnId || null;

  if (isCard) {
    const card = await reqPromise(cardStore.get(expInput.cardId));
    if (!linkedCardTxnId) linkedCardTxnId = uid('txn');
    const oldTxn = await reqPromise(cardTxnStore.get(linkedCardTxnId));
    cardTxnStore.put({
      ...(oldTxn || {}),
      id: linkedCardTxnId,
      cardId: expInput.cardId,
      date: expInput.date,
      amount,
      kind: 'expense',
      description: `${expInput.category}${vehicle ? ' · ' + vehicle.name : ''}`,
      merchant: expInput.vendor || expInput.category,
      station: '',
      category: expInput.category,
      paymentMode: 'OTHER',
      cycleStart: cycleKeyFor(expInput.date, card),
      vehicleId: expInput.vehicleId,
      linkedFuelRefillId: null,
      linkedExpenseId: id,
      notes: expInput.notes || '',
      source: oldTxn?.source || 'manual',
      createdAt: oldTxn?.createdAt || now,
      updatedAt: now,
    });
  } else if (linkedCardTxnId) {
    const oldTxn = await reqPromise(cardTxnStore.get(linkedCardTxnId));
    if (oldTxn && oldTxn.linkedExpenseId === id) cardTxnStore.delete(linkedCardTxnId);
    linkedCardTxnId = null;
  }

  const exp = {
    ...(existing || {}),
    id,
    vehicleId: expInput.vehicleId,
    date: expInput.date,
    odometer: odo,
    category: expInput.category || 'Other',
    amount,
    vendor: expInput.vendor || '',
    paymentMethod: expInput.paymentMethod || 'cash',
    cardId: isCard ? expInput.cardId : null,
    linkedCardTxnId,
    notes: expInput.notes || '',
    receiptId: expInput.receiptId !== undefined ? expInput.receiptId : (existing?.receiptId || null),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  expStore.put(exp);
  if (vehicle && odo && odo > (Number(vehicle.currentOdometer) || 0)) {
    vehicle.currentOdometer = odo;
    vehicle.updatedAt = now;
    vehStore.put(vehicle);
  }
  await txDone(tx);
  return exp;
}

export async function deleteExpenseAtomic(expId, { deleteLinkedCardTxn = true } = {}) {
  const db = await openDB();
  const tx = db.transaction(['vehicleExpenses', 'cardTransactions', 'receipts'], 'readwrite');
  const expStore = tx.objectStore('vehicleExpenses');
  const cardTxnStore = tx.objectStore('cardTransactions');
  const rcptStore = tx.objectStore('receipts');
  const exp = await reqPromise(expStore.get(expId));
  if (!exp) return;
  if (exp.linkedCardTxnId) {
    const linked = await reqPromise(cardTxnStore.get(exp.linkedCardTxnId));
    if (linked && linked.linkedExpenseId === expId) {
      if (deleteLinkedCardTxn) cardTxnStore.delete(linked.id);
      else { linked.linkedExpenseId = null; cardTxnStore.put(linked); }
    }
  }
  if (exp.receiptId) rcptStore.delete(exp.receiptId);
  expStore.delete(expId);
  await txDone(tx);
}

// ── Bulk Import / Replace (Atomic) ───────────────────────────────────────────

export async function applyBulkWrite({ puts = {}, clearAll = false, migrationLog = null } = {}) {
  const db = await openDB();
  const targetStores = clearAll ? STORES : Object.keys(puts).filter(s => STORES.includes(s));
  if (!targetStores.includes('meta') && migrationLog) targetStores.push('meta');
  const tx = db.transaction(targetStores, 'readwrite');
  if (clearAll) {
    for (const s of STORES) {
      if (s === 'meta') continue;
      tx.objectStore(s).clear();
    }
  }
  for (const [storeName, records] of Object.entries(puts)) {
    if (!STORES.includes(storeName) || !Array.isArray(records)) continue;
    const store = tx.objectStore(storeName);
    for (const rec of records) store.put(rec);
  }
  if (migrationLog) {
    const metaStore = tx.objectStore('meta');
    const cur = await reqPromise(metaStore.get('migrations'));
    const list = Array.isArray(cur?.value) ? cur.value : [];
    list.push(migrationLog);
    metaStore.put({ key: 'migrations', value: list });
  }
  await txDone(tx);
}

export async function resetAllData() {
  const db = await openDB();
  const tx = db.transaction(STORES, 'readwrite');
  for (const s of STORES) tx.objectStore(s).clear();
  for (const v of defaultVehicles()) tx.objectStore('vehicles').put(v);
  for (const c of defaultCards()) tx.objectStore('creditCards').put(c);
  tx.objectStore('meta').put({ key: 'settings', value: defaultSettings() });
  tx.objectStore('meta').put({ key: 'schemaVersion', value: 2 });
  await txDone(tx);
}

// ── Receipt Image Compression ────────────────────────────────────────────────

export async function compressAndSaveReceipt(file) {
  if (!file) return null;
  const maxDim = 1280;
  let blob = file;
  if (typeof createImageBitmap === 'function' && file.type.startsWith('image/')) {
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const compressed = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.78));
      if (compressed && compressed.size < file.size) blob = compressed;
      bitmap.close?.();
    } catch { /* fall back to original file */ }
  }
  const rec = {
    id: uid('rcpt'),
    blob,
    mimeType: blob.type || file.type || 'image/jpeg',
    size: blob.size,
    name: file.name || 'receipt.jpg',
    createdAt: new Date().toISOString(),
  };
  await putOne('receipts', rec);
  return rec;
}

// ── Readonly Detection of Legacy FuelTrackerDB_v1 (NEVER writes or deletes!) ─

export async function detectLegacyFuelTrackerDB() {
  if (typeof indexedDB === 'undefined') return null;
  try {
    if (typeof indexedDB.databases === 'function') {
      const list = await indexedDB.databases();
      if (!list.some(d => d.name === LEGACY_DB_NAME)) return null;
    }
    return await new Promise((resolve) => {
      let existed = true;
      const req = indexedDB.open(LEGACY_DB_NAME);
      req.onupgradeneeded = () => {
        // DB didn't exist — abort so we don't create an empty legacy database!
        existed = false;
        req.transaction.abort();
      };
      req.onsuccess = () => {
        const ldb = req.result;
        if (!existed || !ldb.objectStoreNames.contains('app_state')) {
          ldb.close();
          resolve(null);
          return;
        }
        try {
          const tx = ldb.transaction('app_state', 'readonly');
          const getReq = tx.objectStore('app_state').get('main');
          getReq.onsuccess = () => {
            const val = getReq.result?.value || null;
            ldb.close();
            resolve(val);
          };
          getReq.onerror = () => { ldb.close(); resolve(null); };
        } catch {
          ldb.close();
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function saveWeeklyAutoSnapshot(payloadJson) {
  await putOne('meta', { key: 'autoBackupSnapshot', value: { createdAt: new Date().toISOString(), json: payloadJson } });
  await saveSettings({ lastAutoBackupAt: new Date().toISOString() });
}

export async function getWeeklyAutoSnapshot() {
  const row = await getOne('meta', 'autoBackupSnapshot');
  return row?.value || null;
}
