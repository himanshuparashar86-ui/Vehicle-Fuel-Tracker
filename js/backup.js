/**
 * Fuel & Card Tracker — Backup, Restore, Phone-to-Phone Transfer & CSV Exports
 */
import { isEligibleFuel, todayISO } from './domain.js';

function csvCell(v) {
  return '"' + String(v ?? '').replace(/"/g, '""') + '"';
}

export function buildCsv(headers, rows) {
  return '\ufeff' + [headers, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
}

export function triggerDownload(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function shareOrDownloadFile(filename, content, mimeType) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File === 'function') {
    const file = new File([blob], filename, { type: mimeType });
    if (!navigator.canShare || navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: filename });
        return 'shared';
      } catch (err) {
        if (err?.name === 'AbortError') return 'cancelled';
      }
    }
  }
  triggerDownload(filename, blob);
  return 'downloaded';
}

export function serializeUnifiedBackup(snapshot, exportedAt = new Date().toISOString()) {
  const payload = {
    app: 'Fuel & Card Tracker',
    version: 2,
    exportedAt,
    data: {
      settings: snapshot.settings,
      migrations: snapshot.migrations || [],
      vehicles: snapshot.vehicles || [],
      creditCards: snapshot.creditCards || [],
      fuelRefills: snapshot.fuelRefills || [],
      cardTransactions: snapshot.cardTransactions || [],
      cardStatements: snapshot.cardStatements || [],
      rewardRedemptions: snapshot.rewardRedemptions || [],
      vehicleExpenses: snapshot.vehicleExpenses || [],
      reminders: snapshot.reminders || [],
      vehicleDocuments: snapshot.vehicleDocuments || [],
    },
  };
  return JSON.stringify(payload, null, 2);
}

export function exportRefillsCsv(snapshot) {
  const vehMap = new Map(snapshot.vehicles.map(v => [v.id, v.name]));
  const cardMap = new Map(snapshot.creditCards.map(c => [c.id, c.name]));
  const headers = [
    'Date', 'Time', 'Vehicle', 'Fuel', 'Odometer km', 'Quantity', 'Unit',
    'Total INR', 'Price per Unit', 'Tank Full', 'Fuel Light On', 'Missed Before',
    'Station', 'Location', 'Payment Method', 'Credit Card', 'Card Mode', 'Linked Txn ID', 'Notes',
  ];
  const rows = [...snapshot.fuelRefills]
    .sort((a, b) => b.date.localeCompare(a.date))
    .map(r => [
      r.date, r.time || '', vehMap.get(r.vehicleId) || r.vehicleId, r.fuelSubtype || '',
      r.odometer ?? '', r.litres ?? '', r.fuelUnit || 'L',
      r.totalAmount, r.pricePerLitre ?? '', r.isTankFull ? 'Yes' : 'No', r.isFuelLightOn ? 'Yes' : 'No',
      r.missedBefore ? 'Yes' : 'No', r.station || '', r.location || '',
      r.paymentMethod, cardMap.get(r.cardId) || '', r.cardPaymentMode || '', r.linkedCardTxnId || '', r.notes || '',
    ]);
  triggerDownload(`fuel-refills-${todayISO()}.csv`, new Blob([buildCsv(headers, rows)], { type: 'text/csv;charset=utf-8' }));
}

export function exportExpensesCsv(snapshot) {
  const vehMap = new Map(snapshot.vehicles.map(v => [v.id, v.name]));
  const cardMap = new Map(snapshot.creditCards.map(c => [c.id, c.name]));
  const headers = ['Date', 'Vehicle', 'Category', 'Amount INR', 'Odometer km', 'Vendor', 'Payment Method', 'Credit Card', 'Notes'];
  const rows = [...snapshot.vehicleExpenses]
    .sort((a, b) => b.date.localeCompare(a.date))
    .map(e => [
      e.date, vehMap.get(e.vehicleId) || e.vehicleId, e.category, e.amount,
      e.odometer ?? '', e.vendor || '', e.paymentMethod, cardMap.get(e.cardId) || '', e.notes || '',
    ]);
  triggerDownload(`vehicle-expenses-${todayISO()}.csv`, new Blob([buildCsv(headers, rows)], { type: 'text/csv;charset=utf-8' }));
}

export function exportCardTxnsCsv(snapshot) {
  const vehMap = new Map(snapshot.vehicles.map(v => [v.id, v.name]));
  const cardMap = new Map(snapshot.creditCards.map(c => [c.id, c]));
  const headers = [
    'Date', 'Billing Cycle Start', 'Credit Card', 'Type', 'Category', 'Vehicle',
    'Merchant/Station', 'Amount INR', 'Payment Mode', 'Reward Eligible', 'Linked Refill ID', 'Notes',
  ];
  const rows = [...snapshot.cardTransactions]
    .sort((a, b) => b.date.localeCompare(a.date))
    .map(t => {
      const card = cardMap.get(t.cardId);
      return [
        t.date, t.cycleStart || '', card?.name || t.cardId, t.kind || 'fuel', t.category || '',
        vehMap.get(t.vehicleId) || '', t.station || t.merchant || '', t.amount,
        t.paymentMode || 'Unverified', isEligibleFuel(t, card) ? 'Yes' : 'No',
        t.linkedFuelRefillId || '', t.notes || '',
      ];
    });
  triggerDownload(`card-transactions-${todayISO()}.csv`, new Blob([buildCsv(headers, rows)], { type: 'text/csv;charset=utf-8' }));
}
