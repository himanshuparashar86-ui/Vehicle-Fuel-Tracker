import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultCards, defaultVehicles, cycleBounds, cycleKeyFor, statementInfoForCycle,
  isEligibleFuel, rewardStatsForCycle, pointsWalletStats, rewardSummaryForRange,
  computeExactSegments, computeVehicleStats, evaluateReminder, evaluateDocument,
} from '../js/domain.js';
import {
  detectImportFormat, parseFuelTrackerV1, parseFuelLogBackup,
  parseFuelLogRefuelsCsv, parseFuelLogExpensesCsv, buildImportPreview,
} from '../js/migration.js';

test('billing cycles: Himanshu 12-11, Richa 23-22, year rollover & leap year', () => {
  // Himanshu: Jan 11 belongs to Dec 12 – Jan 11
  const h1 = cycleBounds('2026-01-11', 12);
  assert.equal(h1.start, '2025-12-12');
  assert.equal(h1.end, '2026-01-11');
  // Himanshu: Jan 12 starts Jan 12 – Feb 11
  const h2 = cycleBounds('2026-01-12', 12);
  assert.equal(h2.start, '2026-01-12');
  assert.equal(h2.end, '2026-02-11');

  // Richa: Feb 22 belongs to Jan 23 – Feb 22
  const r1 = cycleBounds('2026-02-22', 23);
  assert.equal(r1.start, '2026-01-23');
  assert.equal(r1.end, '2026-02-22');
  // Richa: Feb 23 starts Feb 23 – Mar 22
  const r2 = cycleBounds('2026-02-23', 23);
  assert.equal(r2.start, '2026-02-23');
  assert.equal(r2.end, '2026-03-22');
  // Leap year Feb 29 (2028)
  const rLeap = cycleBounds('2028-02-29', 23);
  assert.equal(rLeap.start, '2028-02-23');
  assert.equal(rLeap.end, '2028-03-22');
  // Statement date check
  const [him, richa] = defaultCards();
  assert.equal(statementInfoForCycle('2026-12-12', him).statementDate, '2027-01-11');
  assert.equal(statementInfoForCycle('2026-12-23', richa).statementDate, '2027-01-22');
});

test('SBI BPCL Octane reward rules, caps & RuPay UPI exclusion', () => {
  const [him, richa] = defaultCards();
  const txns = [
    { id: 't1', cardId: him.id, date: '2026-12-15', amount: 3500, kind: 'fuel', station: 'BPCL', paymentMode: 'POS' },
    { id: 't2', cardId: him.id, date: '2026-12-18', amount: 2000, kind: 'fuel', station: 'BPCL', paymentMode: 'UPI' }, // Excluded!
    { id: 't3', cardId: him.id, date: '2026-12-20', amount: 1500, kind: 'non_fuel', station: '', paymentMode: 'POS' }, // Non-fuel!
    { id: 't4', cardId: him.id, date: '2026-12-25', amount: 4500, kind: 'fuel', station: 'bpcl highway', paymentMode: 'POS' },
    // Different card & cycle
    { id: 't5', cardId: richa.id, date: '2026-12-24', amount: 4000, kind: 'fuel', station: 'BPCL', paymentMode: 'POS' },
  ];
  assert.equal(isEligibleFuel(txns[0], him), true);
  assert.equal(isEligibleFuel(txns[1], him), false);
  assert.equal(isEligibleFuel(txns[2], him), false);
  assert.equal(isEligibleFuel(txns[3], him), true);

  const st = rewardStatsForCycle(txns, him, '2026-12-12');
  assert.equal(st.totalSpend, 11500);
  assert.equal(st.eligibleSpend, 8000);
  assert.equal(st.nonFuelSpend, 1500);
  assert.equal(st.points, (35 + 45) * 25); // 2000 pts
  assert.equal(st.surcharge, 35 + 40); // t4 capped at ₹4,000 => ₹40

  // Per-card per-cycle range summary (no single-cap-across-both-cards bug!)
  const rng = rewardSummaryForRange(txns, [him, richa], '2026-12-01', '2026-12-31');
  assert.equal(rng.eligibleSpend, 12000);
  assert.equal(rng.totalPoints, 2000 + 1000);
  assert.equal(rng.totalSurcharge, 75 + 40);

  // Points wallet carry-forward
  const him2 = { ...him, openingPoints: 500 };
  const wallet = pointsWalletStats(txns, [{ id: 'r1', cardId: him.id, points: 400, date: '2026-12-28' }], him2);
  assert.equal(wallet.balance, 500 + 2000 - 400);
});

test('mileage engine: full-tank, fuel-light, missedBefore, legacy & insufficient data', () => {
  const [fronx] = defaultVehicles();
  // Only 1 refill => insufficient data, NEVER 0/NaN/Infinity
  const one = computeVehicleStats([{ id: '1', vehicleId: fronx.id, date: '2026-12-01', odometer: 1000, litres: 30, totalAmount: 3000, isTankFull: true }], fronx);
  assert.equal(one.hasInsufficientData, true);
  assert.equal(one.avgMileage, null);

  // Full-tank sequence with intermediate partial fill
  const segsFull = computeExactSegments([
    { id: '1', date: '2026-11-01', odometer: 1000, litres: 20, isTankFull: true },
    { id: '2', date: '2026-11-10', odometer: 1300, litres: 10, isTankFull: false },
    { id: '3', date: '2026-11-20', odometer: 1600, litres: 20, isTankFull: true },
    // Missed refill resets tracker!
    { id: '4', date: '2026-11-30', odometer: 2100, litres: 15, isTankFull: true, missedBefore: true },
    { id: '5', date: '2026-12-10', odometer: 2460, litres: 20, isTankFull: true },
  ]);
  assert.equal(segsFull.length, 2);
  assert.equal(segsFull[0].distance, 600);
  assert.equal(segsFull[0].litres, 30); // partial 10 + final 20
  assert.equal(segsFull[0].kmpl, 20);
  assert.equal(segsFull[1].distance, 360);
  assert.equal(segsFull[1].litres, 20);
  assert.equal(segsFull[1].kmpl, 18);

  // Fuel-light sequence: fuel consumed is [start .. end-1]
  const segsLight = computeExactSegments([
    { id: 'a', date: '2026-11-01', odometer: 5000, litres: 15, isFuelLightOn: true },
    { id: 'b', date: '2026-11-10', odometer: 5250, litres: 10, isFuelLightOn: false },
    { id: 'c', date: '2026-11-20', odometer: 5500, litres: 20, isFuelLightOn: true },
  ]);
  assert.equal(segsLight.length, 1);
  assert.equal(segsLight[0].method, 'fuel_light');
  assert.equal(segsLight[0].distance, 500);
  assert.equal(segsLight[0].litres, 25); // 15 + 10 (NOT 20!)
  assert.equal(segsLight[0].kmpl, 20);

  // Legacy Fuel Tracker records with null odo/litres count in spend but don't corrupt mileage
  const withLegacy = computeVehicleStats([
    { id: 'l1', vehicleId: fronx.id, date: '2026-11-01', odometer: null, litres: null, totalAmount: 3000 },
    { id: 'l2', vehicleId: fronx.id, date: '2026-11-15', odometer: null, litres: null, totalAmount: 2500 },
  ], fronx);
  assert.equal(withLegacy.totalSpend, 5500);
  assert.equal(withLegacy.legacyCount, 2);
  assert.equal(withLegacy.hasInsufficientData, true);
});

test('migration: Fuel Tracker v1 preserves IDs, cycles, paymentMode & 1:1 link', () => {
  const ftBackup = {
    app: 'Fuel Tracker',
    version: 1,
    data: {
      cards: [
        { id: 'card_himanshu', name: 'Himanshu SBI Fuel', budget: 10000, cycleStartDay: 12, plannedTxns: 3, openingPoints: 1200 },
        { id: 'card_richa', name: 'Richa SBI Fuel Card', budget: 10000, cycleStartDay: 12, plannedTxns: 3, openingPoints: 400 }, // old bug!
      ],
      transactions: [
        { id: 'txn_100', date: '2026-12-10', amount: 3000, cardId: 'card_himanshu', vehicle: 'Fronx', station: 'BPCL', paymentMode: 'POS', notes: 'test' },
        { id: 'txn_101', date: '2026-12-20', amount: 1500, cardId: 'card_richa', vehicle: 'Celerio', station: 'BPCL', paymentMode: 'UPI', notes: '' },
      ],
      redemptions: [{ id: 'red_1', cardId: 'card_himanshu', points: 500, date: '2026-12-11', value: 125 }],
    },
  };
  assert.equal(detectImportFormat(ftBackup), 'fuel_tracker_v1');
  const parsed = parseFuelTrackerV1(ftBackup, defaultVehicles(), defaultCards());
  assert.equal(parsed.creditCards.find(c => c.id === 'card_richa').cycleStartDay, 23); // preserved 23!
  assert.equal(parsed.creditCards.find(c => c.id === 'card_himanshu').openingPoints, 1200);
  assert.equal(parsed.cardTransactions.length, 2);
  assert.equal(parsed.fuelRefills.length, 2);
  assert.equal(parsed.fuelRefills[0].linkedCardTxnId, 'txn_100');
  assert.equal(parsed.cardTransactions[0].linkedFuelRefillId, parsed.fuelRefills[0].id);
  assert.equal(parsed.fuelRefills[0].odometer, null);
  assert.equal(parsed.fuelRefills[1].cardPaymentMode, 'UPI');
  assert.equal(parsed.rewardRedemptions.length, 1);
});

test('migration: Fuel Log JSON backup skips soft-deletes, maps dual fuel & docs', () => {
  const flBackup = {
    format: 'fuellog-backup',
    version: 1,
    schema: 3,
    vehicles: [
      { id: 'v1', name: 'Fronx', type: 'CAR', fuelType: 'PETROL', secondFuel: 'CNG', tankCapacityL: 37, cngCapacityKg: 8, startOdometer: 1000, colorIndex: 2, archived: false, createdAt: 1730000000000, updatedAt: 1730000000000, deletedAt: null },
      { id: 'v_del', name: 'Deleted Car', type: 'CAR', fuelType: 'PETROL', startOdometer: 0, colorIndex: 0, deletedAt: 1731000000000 },
    ],
    fuelEntries: [
      { id: 'fe1', vehicleId: 'v1', dateTime: 1735000000000, odometer: 1500, amount: 800, pricePerUnit: 80, litres: 10, isTankFull: true, isFuelLightOn: false, missedBefore: false, fuel: 'CNG', station: 'IGL', note: 'CNG fill' },
      { id: 'fe_del', vehicleId: 'v1', dateTime: 1735000000000, odometer: 1600, amount: 500, pricePerUnit: 100, litres: 5, deletedAt: 1735100000000 },
    ],
    expenses: [{ id: 'ex1', vehicleId: 'v1', date: 1735000000000, category: 'SERVICE', amount: 4500, odometer: 1400, note: 'Annual service' }],
    reminders: [{ id: 'rm1', vehicleId: 'v1', title: 'Oil change', intervalKm: 10000, intervalMonths: 12, lastDoneOdometer: 1000, lastDoneDate: 1730000000000 }],
    documents: [{ id: 'dc1', vehicleId: 'v1', type: 'INSURANCE', expiryDate: 1765000000000, note: 'Comprehensive' }],
  };
  assert.equal(detectImportFormat(flBackup), 'fuel_log_json');
  const parsed = parseFuelLogBackup(flBackup, defaultVehicles());
  assert.equal(parsed.vehicles.length, 1);
  assert.equal(parsed.vehicles[0].id, 'veh_fronx'); // merged to existing Fronx!
  assert.equal(parsed.vehicles[0].fuelType, 'Petrol + CNG');
  assert.equal(parsed.fuelRefills.length, 1);
  assert.equal(parsed.fuelRefills[0].fuelUnit, 'kg');
  assert.equal(parsed.fuelRefills[0].paymentMethod, 'other'); // no phantom card txn!
  assert.equal(parsed.cardTransactions.length, 0);
  assert.equal(parsed.vehicleExpenses[0].category, 'Servicing');
  assert.equal(parsed.reminders.length, 1);
  assert.equal(parsed.vehicleDocuments[0].type, 'Insurance');
});

test('migration: Fuel Log CSVs & safe merge preview deduplication', () => {
  const refCsv = 'vehicle,date,time,odometer_km,amount,price_per_litre,litres,tank_full,fuel_light_on,petrol_pump,note,entered_by,fuel\nCiaz,2026-12-01,09:30,45000,3200,100,32,yes,no,"BPCL, Ring Road",Full tank,Phone,Petrol';
  assert.equal(detectImportFormat(refCsv), 'fuel_log_refuels_csv');
  const parsedRef = parseFuelLogRefuelsCsv(refCsv, defaultVehicles());
  assert.equal(parsedRef.fuelRefills.length, 1);
  assert.equal(parsedRef.fuelRefills[0].vehicleId, 'veh_ciaz');
  assert.equal(parsedRef.fuelRefills[0].station, 'BPCL, Ring Road');
  assert.equal(parsedRef.fuelRefills[0].isTankFull, true);

  const expCsv = 'vehicle,date,category,amount,odometer_km,note,entered_by\nCiaz,2026-12-02,Tyres,6000,45050,Front pair,Phone';
  assert.equal(detectImportFormat(expCsv), 'fuel_log_expenses_csv');
  assert.equal(parseFuelLogExpensesCsv(expCsv, defaultVehicles()).vehicleExpenses.length, 1);

  const preview = buildImportPreview(
    { sourceLabel: 'Test', fuelRefills: parsedRef.fuelRefills },
    { fuelRefills: parsedRef.fuelRefills },
    'merge'
  );
  assert.equal(preview.summary.fuelRefills.skipped, 1);
  assert.equal(preview.summary.fuelRefills.added, 0);
});

test('reminders & documents evaluation', () => {
  const rOver = evaluateReminder({ status: 'active', intervalKm: 10000, lastDoneOdometer: 5000, intervalMonths: 12, lastDoneDate: '2026-01-01' }, 15500, '2026-12-01');
  assert.equal(rOver.state, 'overdue');
  const rSoon = evaluateReminder({ status: 'active', dueDate: '2026-12-10' }, 5000, '2026-12-01');
  assert.equal(rSoon.state, 'due_soon');
  const dExp = evaluateDocument({ expiryDate: '2026-11-20' }, '2026-12-01');
  assert.equal(dExp.state, 'overdue');
  const dOk = evaluateDocument({ expiryDate: '2027-06-01' }, '2026-12-01');
  assert.equal(dOk.state, 'ok');
});

test('reward points redemption refill: deducts from card wallet & counts in mileage without inflating card bill', () => {
  const [him, richa] = defaultCards();
  const [fronx] = defaultVehicles();
  const himWithOpening = { ...him, openingPoints: 2000 };
  const richaWithOpening = { ...richa, openingPoints: 1000 };

  const cardTxns = [
    { id: 't1', cardId: him.id, date: '2026-12-15', amount: 4000, kind: 'fuel', station: 'BPCL', paymentMode: 'POS' },
  ];
  const redemptions = [
    { id: 'red_1', cardId: him.id, points: 1000, date: '2026-12-20', value: 250, linkedFuelRefillId: 'ref_pts_1' },
  ];

  // Deducted from Himanshu ONLY, Richa untouched
  assert.equal(pointsWalletStats(cardTxns, redemptions, himWithOpening).balance, 2000 + 1000 - 1000);
  assert.equal(pointsWalletStats(cardTxns, redemptions, richaWithOpening).balance, 1000);
  // Billing cycle spend only counts the ₹4,000 POS txn (NOT the ₹250 redemption!)
  assert.equal(rewardStatsForCycle(cardTxns, him, '2026-12-12').totalSpend, 4000);

  // Mileage counts the redeemed fuel accurately
  const stats = computeVehicleStats([
    { id: 'ref_1', vehicleId: fronx.id, date: '2026-12-15', odometer: 10000, litres: 40, totalAmount: 4000, isTankFull: true, paymentMethod: 'credit_card' },
    { id: 'ref_pts_1', vehicleId: fronx.id, date: '2026-12-20', odometer: 10200, litres: 10, totalAmount: 1000, isTankFull: true, paymentMethod: 'reward_points', cardId: him.id, pointsRedeemed: 1000 },
  ], fronx);
  assert.equal(stats.avgMileage, 20); // 200 km / 10 L
  assert.equal(stats.distance, 200);
});
