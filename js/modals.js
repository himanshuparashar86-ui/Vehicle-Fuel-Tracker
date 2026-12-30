/**
 * Fuel & Card Tracker — Modal Forms & Confirmations
 */
import {
  REWARD_RULES, VEHICLE_COLORS, VEHICLE_TYPES, FUEL_TYPES, EXPENSE_CATEGORIES, DOCUMENT_TYPES,
  REMINDER_TYPES, safeHtml, fmtMoney, todayISO, uid, cycleBounds, pointsWalletStats,
} from './domain.js';
import {
  saveFuelRefillAtomic, deleteFuelRefillAtomic, saveCardTransactionAtomic,
  deleteCardTransactionAtomic, saveExpenseAtomic, deleteExpenseAtomic,
  putOne, deleteOne, compressAndSaveReceipt, getOne, applyBulkWrite,
} from './db.js';
import { t } from './i18n.js';

export function createModalController({ getState, refresh, toast }) {
  const overlay = document.getElementById('modalOverlay');
  const sheet = document.getElementById('modalSheet');

  function openSheet(html) {
    sheet.innerHTML = html;
    overlay.classList.add('open');
    sheet.querySelector('[data-close]')?.addEventListener('click', close);
  }

  function close() {
    overlay.classList.remove('open');
    sheet.innerHTML = '';
  }

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay.classList.contains('open')) close();
  });

  function openMoreMenu(navigate) {
    openSheet(`
      <div class="sheet-head"><h2>${safeHtml(t('nav_more'))}</h2><button class="btn secondary small" data-close>${safeHtml(t('close'))}</button></div>
      <div class="more-grid">
        <button class="more-tile" data-go="rewards"><span>🎁</span>${safeHtml(t('nav_rewards'))}</button>
        <button class="more-tile" data-go="transactions"><span>▤</span>${safeHtml(t('nav_transactions'))}</button>
        <button class="more-tile" data-go="reports"><span>▥</span>${safeHtml(t('nav_reports'))}</button>
        <button class="more-tile" data-go="reminders"><span>🔔</span>${safeHtml(t('nav_reminders'))}</button>
        <button class="more-tile" data-go="settings"><span>⚙</span>${safeHtml(t('nav_settings'))}</button>
      </div>
    `);
    sheet.querySelectorAll('[data-go]').forEach(btn => {
      btn.addEventListener('click', () => { close(); navigate(btn.dataset.go); });
    });
  }

  function confirmDelete({ title, message, checkboxLabel = null, checkboxDefault = true, confirmText = 'Delete', onConfirm }) {
    openSheet(`
      <div class="sheet-head"><h2>${safeHtml(title)}</h2><button class="btn secondary small" data-close>${safeHtml(t('cancel'))}</button></div>
      <p class="sub" style="font-size:13.5px;color:var(--ink)">${safeHtml(message)}</p>
      ${checkboxLabel ? `<label class="check-chip" style="margin:12px 0;width:100%"><input type="checkbox" id="cdCheck" ${checkboxDefault ? 'checked' : ''}><span>${safeHtml(checkboxLabel)}</span></label>` : ''}
      <div class="actions" style="justify-content:flex-end;margin-top:16px">
        <button class="btn secondary" data-close>${safeHtml(t('cancel'))}</button>
        <button class="btn danger" id="cdOk">${safeHtml(confirmText)}</button>
      </div>
    `);
    sheet.querySelector('#cdOk').addEventListener('click', async () => {
      const checked = sheet.querySelector('#cdCheck')?.checked ?? false;
      await onConfirm(checked);
      close();
    });
  }

  // ── Fuel Refill Modal (Single Source of Truth <-> Card Txn) ────────────────
  function openRefillModal(refillId = null, prefill = {}) {
    const st = getState();
    const existing = refillId ? st.fuelRefills.find(r => r.id === refillId) : null;
    const vehicles = st.vehicles.filter(v => !v.archived || v.id === existing?.vehicleId);
    const cards = st.creditCards.filter(c => c.active !== false || c.id === existing?.cardId);
    if (!vehicles.length) { toast('Add a vehicle first'); return; }

    const r = existing || {
      vehicleId: prefill.vehicleId || vehicles[0].id,
      date: prefill.date || todayISO(),
      time: '',
      odometer: '',
      litres: '',
      totalAmount: prefill.amount || '',
      pricePerLitre: '',
      fuelSubtype: '',
      isTankFull: false,
      isFuelLightOn: false,
      missedBefore: false,
      station: 'BPCL',
      location: '',
      paymentMethod: prefill.paymentMethod || (cards.length ? 'credit_card' : 'upi'),
      cardId: prefill.cardId || cards[0]?.id || '',
      cardPaymentMode: prefill.cardPaymentMode || 'POS',
      pointsRedeemed: prefill.pointsRedeemed || '',
      notes: '',
      receiptId: null,
    };

    const selVeh = vehicles.find(v => v.id === r.vehicleId) || vehicles[0];
    const isDual = selVeh.fuelType === 'Petrol + CNG' || Boolean(selVeh.secondFuel);
    const defaultFuel = r.fuelSubtype || (selVeh.fuelType === 'Diesel' ? 'Diesel' : selVeh.fuelType === 'CNG' ? 'CNG' : 'Petrol');
    const modalHeading = prefill.title || (existing
      ? (existing.paymentMethod === 'reward_points' ? 'Edit points redemption fill-up' : 'Edit fuel refill')
      : (r.paymentMethod === 'reward_points' ? '🎁 Redeem points for fuel' : 'Add fuel refill'));

    openSheet(`
      <div class="sheet-head">
        <h2>${safeHtml(modalHeading)}</h2>
        <button class="btn secondary small" data-close>${safeHtml(t('close'))}</button>
      </div>
      <form id="refillForm">
        <div class="form-grid">
          <div class="field">
            <label>Vehicle</label>
            <select id="rfVeh" required>${vehicles.map(v => `<option value="${safeHtml(v.id)}" ${v.id === r.vehicleId ? 'selected' : ''}>${safeHtml(v.name)} (${safeHtml(v.fuelType)})</option>`).join('')}</select>
          </div>
          <div class="field ${isDual ? '' : 'hidden'}" id="rfFuelTypeWrap">
            <label>Fuel</label>
            <select id="rfFuelSubtype">
              <option value="Petrol" ${defaultFuel === 'Petrol' ? 'selected' : ''}>Petrol (L)</option>
              <option value="CNG" ${defaultFuel === 'CNG' ? 'selected' : ''}>CNG (kg)</option>
            </select>
          </div>
          <div class="field"><label>Date</label><input id="rfDate" type="date" required value="${safeHtml(r.date)}"></div>
          <div class="field"><label>Time (optional)</label><input id="rfTime" type="time" value="${safeHtml(r.time || '')}"></div>
          <div class="field">
            <label>Payment method</label>
            <select id="rfPay">
              <option value="credit_card" ${r.paymentMethod === 'credit_card' ? 'selected' : ''}>Credit card (auto-links txn)</option>
              <option value="reward_points" ${r.paymentMethod === 'reward_points' ? 'selected' : ''}>🎁 Reward points (redeem for fuel)</option>
              <option value="upi" ${r.paymentMethod === 'upi' ? 'selected' : ''}>UPI</option>
              <option value="cash" ${r.paymentMethod === 'cash' ? 'selected' : ''}>Cash</option>
              <option value="debit_card" ${r.paymentMethod === 'debit_card' ? 'selected' : ''}>Debit card</option>
              <option value="other" ${r.paymentMethod === 'other' ? 'selected' : ''}>Other</option>
            </select>
          </div>
          <div class="field" id="rfCardWrap">
            <label id="rfCardLabel">Credit card</label>
            <select id="rfCard">${cards.map(c => {
              const w = pointsWalletStats(st.cardTransactions, st.rewardRedemptions, c);
              const restore = (existing && existing.paymentMethod === 'reward_points' && existing.cardId === c.id) ? (Number(existing.pointsRedeemed) || 0) : 0;
              return `<option value="${safeHtml(c.id)}" data-name="${safeHtml(c.name)}" data-pts="${w.balance + restore}" ${c.id === r.cardId ? 'selected' : ''}>${safeHtml(c.name)}</option>`;
            }).join('')}</select>
          </div>
          <div class="field hidden" id="rfPtsWrap">
            <label>Points redeemed</label>
            <input id="rfPts" type="number" min="1" step="1" inputmode="numeric" value="${safeHtml(r.pointsRedeemed || '')}" placeholder="e.g. 500">
            <div class="hint-inline" id="rfPtsAvail"></div>
          </div>
          <div class="field"><label id="rfAmtLabel">Total amount (₹)</label><input id="rfAmount" type="number" step="0.01" min="1" required inputmode="decimal" value="${safeHtml(r.totalAmount ?? '')}"></div>
          <div class="field"><label id="rfQtyLabel">Quantity (${defaultFuel === 'CNG' ? 'kg' : 'L'})</label><input id="rfLitres" type="number" step="0.001" min="0" inputmode="decimal" value="${safeHtml(r.litres ?? '')}" placeholder="Optional for quick entry"></div>
          <div class="field"><label>Price per unit (₹)</label><input id="rfPrice" type="number" step="0.01" min="0" inputmode="decimal" value="${safeHtml(r.pricePerLitre ?? '')}" placeholder="Auto-calculated"></div>
          <div class="field"><label>Odometer (km)</label><input id="rfOdo" type="number" step="0.1" min="0" inputmode="decimal" value="${safeHtml(r.odometer ?? '')}" placeholder="Current reading"></div>
          <div class="field"><label>Fuel station</label><input id="rfStation" value="${safeHtml(r.station || '')}" placeholder="BPCL, IndianOil, HP..."></div>
          <div class="field"><label>Location (optional)</label><input id="rfLoc" value="${safeHtml(r.location || '')}" placeholder="City / highway"></div>
          <div class="field field-span-2" id="rfModeWrap">
            <label>Card payment mode (for SBI BPCL Octane rewards)</label>
            <select id="rfMode">
              <option value="POS" ${(r.cardPaymentMode || 'POS') === 'POS' ? 'selected' : ''}>SBI BPCL Octane card at BPCL POS (eligible)</option>
              <option value="UPI" ${r.cardPaymentMode === 'UPI' ? 'selected' : ''}>RuPay UPI (excluded from rewards)</option>
              <option value="OTHER" ${r.cardPaymentMode === 'OTHER' ? 'selected' : ''}>Other card payment</option>
            </select>
          </div>
          <div class="field field-span-2">
            <div class="check-row">
              <label class="check-chip"><input type="checkbox" id="rfFull" ${r.isTankFull ? 'checked' : ''}> Full tank</label>
              <label class="check-chip"><input type="checkbox" id="rfLight" ${r.isFuelLightOn ? 'checked' : ''}> Fuel light was on</label>
              <label class="check-chip"><input type="checkbox" id="rfMissed" ${r.missedBefore ? 'checked' : ''}> Missed a previous fill-up</label>
            </div>
          </div>
          <div class="field field-span-2"><label>Notes</label><textarea id="rfNotes" placeholder="Any extra details...">${safeHtml(r.notes || '')}</textarea></div>
          <div class="field field-span-2"><label>Receipt photo (optional, compressed locally)</label><input id="rfReceipt" type="file" accept="image/*" capture="environment"></div>
        </div>
        <div id="rfHint" class="hint hidden"></div>
        <button class="btn full" id="rfSubmitBtn" type="submit" style="margin-top:10px">${existing ? 'Update refill' : (r.paymentMethod === 'reward_points' ? 'Redeem & save refill' : 'Save refill')}</button>
      </form>
    `);

    const amtEl = sheet.querySelector('#rfAmount');
    const qtyEl = sheet.querySelector('#rfLitres');
    const pplEl = sheet.querySelector('#rfPrice');
    const payEl = sheet.querySelector('#rfPay');
    const cardEl = sheet.querySelector('#rfCard');
    const cardWrap = sheet.querySelector('#rfCardWrap');
    const cardLabel = sheet.querySelector('#rfCardLabel');
    const ptsWrap = sheet.querySelector('#rfPtsWrap');
    const ptsEl = sheet.querySelector('#rfPts');
    const ptsAvailEl = sheet.querySelector('#rfPtsAvail');
    const amtLabel = sheet.querySelector('#rfAmtLabel');
    const modeWrap = sheet.querySelector('#rfModeWrap');
    const hintEl = sheet.querySelector('#rfHint');
    const vehEl = sheet.querySelector('#rfVeh');
    const dualWrap = sheet.querySelector('#rfFuelTypeWrap');
    const subEl = sheet.querySelector('#rfFuelSubtype');
    const qtyLabel = sheet.querySelector('#rfQtyLabel');
    const submitBtn = sheet.querySelector('#rfSubmitBtn');

    function getAvailForSelectedCard() {
      const card = st.creditCards.find(c => c.id === cardEl.value);
      if (!card) return 0;
      const w = pointsWalletStats(st.cardTransactions, st.rewardRedemptions, card);
      const restore = (existing && existing.paymentMethod === 'reward_points' && existing.cardId === card.id)
        ? (Number(existing.pointsRedeemed) || 0) : 0;
      return w.balance + restore;
    }

    function syncPay() {
      const isCard = payEl.value === 'credit_card';
      const isPts = payEl.value === 'reward_points';
      cardWrap.classList.toggle('hidden', !isCard && !isPts);
      cardLabel.textContent = isPts ? 'Redeem from card' : 'Credit card';
      modeWrap.classList.toggle('hidden', !isCard);
      ptsWrap.classList.toggle('hidden', !isPts);
      amtLabel.textContent = isPts ? 'Fuel value (₹, auto from pts)' : 'Total amount (₹)';
      if (!existing) submitBtn.textContent = isPts ? 'Redeem & save refill' : 'Save refill';
      ptsEl.required = isPts;
      cardEl.querySelectorAll('option').forEach(opt => {
        const baseName = opt.dataset.name || opt.textContent;
        const pts = Number(opt.dataset.pts) || 0;
        opt.textContent = isPts ? `${baseName} (${pts.toLocaleString('en-IN')} pts)` : baseName;
      });

      const amt = Number(amtEl.value) || 0;
      if (isPts) {
        const avail = getAvailForSelectedCard();
        const card = st.creditCards.find(c => c.id === cardEl.value);
        ptsAvailEl.textContent = `Available: ${avail.toLocaleString('en-IN')} pts (≈ ${fmtMoney(avail * REWARD_RULES.pointValue, 2)})`;
        hintEl.className = 'hint';
        hintEl.textContent = `Deducts points from ${card?.name || 'selected card'} and logs this fuel in Fuel Log for mileage — adds ₹0 to your card bill and earns no new points.`;
      } else if (isCard && amt > 4000) {
        hintEl.className = 'hint warn';
        hintEl.textContent = 'Alert: exceeds the ₹4,000 per-transaction BPCL surcharge-waiver cap.';
      } else if (isCard) {
        hintEl.className = 'hint';
        hintEl.textContent = 'Links automatically to 1 credit-card transaction (no duplicates). BPCL POS ≤ ₹4,000 qualifies for surcharge waiver.';
      } else {
        hintEl.className = 'hint hidden';
      }
    }
    function syncVehicleFuel() {
      const v = vehicles.find(x => x.id === vehEl.value);
      const dual = v && (v.fuelType === 'Petrol + CNG' || Boolean(v.secondFuel));
      dualWrap.classList.toggle('hidden', !dual);
      const unit = dual ? (subEl.value === 'CNG' ? 'kg' : 'L') : (v?.fuelType === 'CNG' ? 'kg' : 'L');
      qtyLabel.textContent = `Quantity (${unit})`;
    }
    function recalcFuelMath() {
      const a = Number(amtEl.value), q = Number(qtyEl.value), p = Number(pplEl.value);
      if (a > 0 && q > 0) pplEl.value = (a / q).toFixed(2);
      else if (a > 0 && p > 0 && !qtyEl.value) qtyEl.value = (a / p).toFixed(3);
    }

    ptsEl.addEventListener('input', () => {
      const pts = Math.floor(Number(ptsEl.value) || 0);
      if (pts > 0) {
        amtEl.value = (pts * REWARD_RULES.pointValue).toFixed(2);
        recalcFuelMath();
      }
    });
    amtEl.addEventListener('input', () => {
      if (payEl.value === 'reward_points' && !ptsEl.value && Number(amtEl.value) > 0) {
        ptsEl.value = Math.round(Number(amtEl.value) / REWARD_RULES.pointValue);
      }
      recalcFuelMath();
      syncPay();
    });
    qtyEl.addEventListener('input', () => {
      const a = Number(amtEl.value), q = Number(qtyEl.value);
      if (a > 0 && q > 0) pplEl.value = (a / q).toFixed(2);
    });
    pplEl.addEventListener('input', () => {
      const a = Number(amtEl.value), p = Number(pplEl.value);
      if (a > 0 && p > 0) qtyEl.value = (a / p).toFixed(3);
    });
    payEl.addEventListener('change', syncPay);
    cardEl.addEventListener('change', syncPay);
    vehEl.addEventListener('change', syncVehicleFuel);
    subEl.addEventListener('change', syncVehicleFuel);
    syncPay();
    syncVehicleFuel();

    sheet.querySelector('#refillForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const isPts = payEl.value === 'reward_points';
      const ptsVal = isPts ? Math.floor(Number(ptsEl.value) || 0) : 0;
      if (isPts) {
        const avail = getAvailForSelectedCard();
        if (ptsVal < 1) { toast('Enter valid redeemed points'); return; }
        if (ptsVal > avail) { toast(`Only ${avail.toLocaleString('en-IN')} points available on this card`); return; }
      }
      const v = vehicles.find(x => x.id === vehEl.value);
      const dual = v && (v.fuelType === 'Petrol + CNG' || Boolean(v.secondFuel));
      const fuelSubtype = dual ? subEl.value : (v?.fuelType === 'Diesel' ? 'Diesel' : v?.fuelType === 'CNG' ? 'CNG' : 'Petrol');
      let receiptId = existing?.receiptId || null;
      const file = sheet.querySelector('#rfReceipt').files?.[0];
      if (file) {
        const saved = await compressAndSaveReceipt(file);
        if (saved) receiptId = saved.id;
      }
      await saveFuelRefillAtomic({
        id: existing?.id,
        vehicleId: vehEl.value,
        date: sheet.querySelector('#rfDate').value,
        time: sheet.querySelector('#rfTime').value,
        totalAmount: Number(amtEl.value),
        litres: qtyEl.value === '' ? null : Number(qtyEl.value),
        pricePerLitre: pplEl.value === '' ? null : Number(pplEl.value),
        odometer: sheet.querySelector('#rfOdo').value === '' ? null : Number(sheet.querySelector('#rfOdo').value),
        fuelSubtype,
        fuelUnit: fuelSubtype === 'CNG' ? 'kg' : 'L',
        isTankFull: sheet.querySelector('#rfFull').checked,
        isFuelLightOn: sheet.querySelector('#rfLight').checked,
        missedBefore: sheet.querySelector('#rfMissed').checked,
        station: sheet.querySelector('#rfStation').value.trim(),
        location: sheet.querySelector('#rfLoc').value.trim(),
        paymentMethod: payEl.value,
        cardId: (payEl.value === 'credit_card' || isPts) ? cardEl.value : null,
        cardPaymentMode: payEl.value === 'credit_card' ? sheet.querySelector('#rfMode').value : null,
        pointsRedeemed: isPts ? ptsVal : 0,
        notes: sheet.querySelector('#rfNotes').value.trim(),
        receiptId,
      });
      close();
      await refresh();
      toast(existing ? 'Refill updated' : (isPts ? `Redeemed ${ptsVal.toLocaleString('en-IN')} pts & logged refill` : 'Refill saved'));
    });
  }

  // ── Credit Card Transaction Modal (Fuel links 1:1 or Non-Fuel stays card-only) ─
  function openCardTxnModal(txnId = null, prefill = {}) {
    const st = getState();
    const existing = txnId ? st.cardTransactions.find(x => x.id === txnId) : null;
    const linkedRef = existing?.linkedFuelRefillId ? st.fuelRefills.find(r => r.id === existing.linkedFuelRefillId) : null;
    const cards = st.creditCards.filter(c => c.active !== false || c.id === existing?.cardId);
    const vehicles = st.vehicles.filter(v => !v.archived || v.id === existing?.vehicleId);
    const tx = existing || {
      cardId: prefill.cardId || cards[0]?.id || '',
      date: prefill.date || todayISO(),
      amount: prefill.amount || '',
      kind: prefill.kind || 'fuel',
      station: 'BPCL',
      merchant: '',
      category: 'Fuel',
      paymentMode: 'POS',
      vehicleId: prefill.vehicleId || vehicles[0]?.id || '',
      notes: '',
    };

    openSheet(`
      <div class="sheet-head">
        <h2>${existing ? 'Edit card transaction' : 'Add card transaction'}</h2>
        <button class="btn secondary small" data-close>${safeHtml(t('close'))}</button>
      </div>
      <form id="cardTxnForm">
        <div class="form-grid">
          <div class="field"><label>Credit card</label><select id="ctCard">${cards.map(c => `<option value="${safeHtml(c.id)}" ${c.id === tx.cardId ? 'selected' : ''}>${safeHtml(c.name)}</option>`).join('')}</select></div>
          <div class="field">
            <label>Transaction type</label>
            <select id="ctKind">
              <option value="fuel" ${tx.kind === 'fuel' ? 'selected' : ''}>Fuel purchase</option>
              <option value="non_fuel" ${tx.kind === 'non_fuel' ? 'selected' : ''}>Non-fuel card expense</option>
            </select>
          </div>
          <div class="field"><label>Date</label><input id="ctDate" type="date" required value="${safeHtml(tx.date)}"></div>
          <div class="field"><label>Amount (₹)</label><input id="ctAmt" type="number" step="0.01" min="1" required inputmode="decimal" value="${safeHtml(tx.amount)}"></div>
          <div class="field" id="ctStationWrap"><label>Fuel station</label><input id="ctStation" value="${safeHtml(tx.station || tx.merchant || 'BPCL')}"></div>
          <div class="field" id="ctVehWrap">
            <label>Link to vehicle (creates/updates 1 refill)</label>
            <select id="ctVeh">
              <option value="">Don't link to a vehicle</option>
              ${vehicles.map(v => `<option value="${safeHtml(v.id)}" ${v.id === tx.vehicleId ? 'selected' : ''}>${safeHtml(v.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field" id="ctLitresWrap"><label>Litres / kg (optional)</label><input id="ctLitres" type="number" step="0.001" value="${safeHtml(linkedRef?.litres ?? '')}"></div>
          <div class="field" id="ctOdoWrap"><label>Odometer km (optional)</label><input id="ctOdo" type="number" step="0.1" value="${safeHtml(linkedRef?.odometer ?? '')}"></div>
          <div class="field hidden" id="ctMerchWrap"><label>Merchant / Description</label><input id="ctMerch" value="${safeHtml(tx.merchant || tx.description || '')}" placeholder="e.g. Amazon, Dining"></div>
          <div class="field hidden" id="ctCatWrap">
            <label>Category</label>
            <select id="ctCat">
              ${['Shopping', 'Dining', 'Groceries', 'Travel', 'Utilities', 'Medical', 'Other'].map(cat => `<option ${tx.category === cat ? 'selected' : ''}>${cat}</option>`).join('')}
            </select>
          </div>
          <div class="field field-span-2" id="ctModeWrap">
            <label>Card payment mode</label>
            <select id="ctMode">
              <option value="POS" ${(tx.paymentMode || 'POS') === 'POS' ? 'selected' : ''}>SBI BPCL Octane at BPCL POS (eligible)</option>
              <option value="UPI" ${tx.paymentMode === 'UPI' ? 'selected' : ''}>RuPay UPI (excluded)</option>
              <option value="OTHER" ${tx.paymentMode === 'OTHER' ? 'selected' : ''}>Other card payment</option>
            </select>
          </div>
          <div class="field field-span-2" id="ctFlagsWrap">
            <div class="check-row">
              <label class="check-chip"><input type="checkbox" id="ctFull" ${linkedRef?.isTankFull ? 'checked' : ''}> Full tank</label>
              <label class="check-chip"><input type="checkbox" id="ctLight" ${linkedRef?.isFuelLightOn ? 'checked' : ''}> Fuel light on</label>
            </div>
          </div>
          <div class="field field-span-2"><label>Notes</label><input id="ctNotes" value="${safeHtml(tx.notes || '')}" placeholder="Optional notes"></div>
        </div>
        <div id="ctHint" class="hint">Linked fuel transactions stay in strict 1:1 sync with Fuel Log (zero duplicates).</div>
        <button class="btn full" type="submit" style="margin-top:10px">${existing ? 'Update transaction' : 'Save transaction'}</button>
      </form>
    `);

    const kindEl = sheet.querySelector('#ctKind');
    function syncKind() {
      const isFuel = kindEl.value === 'fuel';
      ['#ctStationWrap', '#ctVehWrap', '#ctLitresWrap', '#ctOdoWrap', '#ctModeWrap', '#ctFlagsWrap']
        .forEach(s => sheet.querySelector(s).classList.toggle('hidden', !isFuel));
      ['#ctMerchWrap', '#ctCatWrap']
        .forEach(s => sheet.querySelector(s).classList.toggle('hidden', isFuel));
      sheet.querySelector('#ctHint').textContent = isFuel
        ? 'Linking to a vehicle updates/creates ONE Fuel Log refill automatically (never duplicates).'
        : 'Non-fuel card transactions stay strictly inside Credit Cards and never affect mileage stats.';
    }
    kindEl.addEventListener('change', syncKind);
    syncKind();

    sheet.querySelector('#cardTxnForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const isFuel = kindEl.value === 'fuel';
      const vehId = isFuel ? sheet.querySelector('#ctVeh').value : '';
      await saveCardTransactionAtomic({
        id: existing?.id,
        cardId: sheet.querySelector('#ctCard').value,
        date: sheet.querySelector('#ctDate').value,
        amount: Number(sheet.querySelector('#ctAmt').value),
        kind: kindEl.value,
        station: isFuel ? sheet.querySelector('#ctStation').value.trim() : '',
        merchant: isFuel ? sheet.querySelector('#ctStation').value.trim() : sheet.querySelector('#ctMerch').value.trim(),
        description: isFuel ? '' : (sheet.querySelector('#ctMerch').value.trim() || sheet.querySelector('#ctCat').value),
        category: isFuel ? 'Fuel' : sheet.querySelector('#ctCat').value,
        paymentMode: isFuel ? sheet.querySelector('#ctMode').value : 'OTHER',
        vehicleId: vehId || null,
        notes: sheet.querySelector('#ctNotes').value.trim(),
      }, isFuel && vehId ? {
        syncRefill: true,
        litres: sheet.querySelector('#ctLitres').value,
        odometer: sheet.querySelector('#ctOdo').value,
        isTankFull: sheet.querySelector('#ctFull').checked,
        isFuelLightOn: sheet.querySelector('#ctLight').checked,
      } : null);
      close();
      await refresh();
      toast(existing ? 'Transaction updated' : 'Transaction saved');
    });
  }

  // ── Vehicle Modal ──────────────────────────────────────────────────────────
  function openVehicleModal(vehicleId = null) {
    const st = getState();
    const existing = vehicleId ? st.vehicles.find(v => v.id === vehicleId) : null;
    const v = existing || {
      name: '', type: 'Car', fuelType: 'Petrol', currentOdometer: 0,
      tankCapacityL: '', reserveL: '', cngCapacityKg: '', color: VEHICLE_COLORS[st.vehicles.length % VEHICLE_COLORS.length], archived: false,
    };
    let chosenColor = v.color || VEHICLE_COLORS[0];

    openSheet(`
      <div class="sheet-head"><h2>${existing ? 'Edit vehicle' : 'Add vehicle'}</h2><button class="btn secondary small" data-close>${safeHtml(t('close'))}</button></div>
      <form id="vehForm">
        <div class="form-grid">
          <div class="field"><label>Vehicle name</label><input id="vfName" required value="${safeHtml(v.name)}" placeholder="e.g. Fronx, Activa"></div>
          <div class="field"><label>Vehicle type</label><select id="vfType">${VEHICLE_TYPES.map(x => `<option ${v.type === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
          <div class="field"><label>Fuel type</label><select id="vfFuel">${FUEL_TYPES.map(x => `<option ${v.fuelType === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
          <div class="field"><label>Current odometer (km)</label><input id="vfOdo" type="number" step="0.1" min="0" value="${safeHtml(v.currentOdometer ?? 0)}"></div>
          <div class="field"><label>Tank capacity (L)</label><input id="vfTank" type="number" step="0.1" min="0" value="${safeHtml(v.tankCapacityL ?? '')}"></div>
          <div class="field"><label>Reserve capacity (L)</label><input id="vfRes" type="number" step="0.1" min="0" value="${safeHtml(v.reserveL ?? '')}"></div>
          <div class="field ${v.fuelType === 'Petrol + CNG' ? '' : 'hidden'}" id="vfCngWrap"><label>CNG cylinder capacity (kg)</label><input id="vfCng" type="number" step="0.1" min="0" value="${safeHtml(v.cngCapacityKg ?? '')}"></div>
          <div class="field field-span-2">
            <label>Vehicle colour</label>
            <div class="color-swatches" id="vfSwatches">
              ${VEHICLE_COLORS.map(c => `<button type="button" class="swatch ${c === chosenColor ? 'selected' : ''}" data-c="${c}" style="background:${c}" aria-label="${c}"></button>`).join('')}
            </div>
          </div>
        </div>
        <button class="btn full" type="submit" style="margin-top:12px">${existing ? 'Update vehicle' : 'Add vehicle'}</button>
      </form>
    `);

    sheet.querySelector('#vfFuel').addEventListener('change', e => {
      sheet.querySelector('#vfCngWrap').classList.toggle('hidden', e.target.value !== 'Petrol + CNG');
    });
    sheet.querySelectorAll('.swatch').forEach(sw => {
      sw.addEventListener('click', () => {
        chosenColor = sw.dataset.c;
        sheet.querySelectorAll('.swatch').forEach(x => x.classList.toggle('selected', x === sw));
      });
    });
    sheet.querySelector('#vehForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const now = new Date().toISOString();
      const fuelType = sheet.querySelector('#vfFuel').value;
      const rec = {
        ...(existing || {}),
        id: existing?.id || uid('veh'),
        name: sheet.querySelector('#vfName').value.trim(),
        legacyName: existing?.legacyName || sheet.querySelector('#vfName').value.trim(),
        type: sheet.querySelector('#vfType').value,
        fuelType,
        secondFuel: fuelType === 'Petrol + CNG' ? 'CNG' : null,
        currentOdometer: Number(sheet.querySelector('#vfOdo').value) || 0,
        startOdometer: existing?.startOdometer ?? (Number(sheet.querySelector('#vfOdo').value) || 0),
        tankCapacityL: sheet.querySelector('#vfTank').value === '' ? null : Number(sheet.querySelector('#vfTank').value),
        reserveL: sheet.querySelector('#vfRes').value === '' ? null : Number(sheet.querySelector('#vfRes').value),
        cngCapacityKg: sheet.querySelector('#vfCng').value === '' ? null : Number(sheet.querySelector('#vfCng').value),
        color: chosenColor,
        archived: existing?.archived || false,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };
      await putOne('vehicles', rec);
      close();
      await refresh();
      toast(existing ? 'Vehicle updated' : 'Vehicle added');
    });
  }

  // ── Vehicle Expense Modal ──────────────────────────────────────────────────
  function openExpenseModal(expId = null) {
    const st = getState();
    const existing = expId ? st.vehicleExpenses.find(x => x.id === expId) : null;
    const vehicles = st.vehicles.filter(v => !v.archived || v.id === existing?.vehicleId);
    const cards = st.creditCards.filter(c => c.active !== false);
    const ex = existing || {
      vehicleId: vehicles[0]?.id || '', date: todayISO(), category: 'Servicing',
      amount: '', odometer: '', vendor: '', paymentMethod: 'upi', cardId: cards[0]?.id || '', notes: '',
    };

    openSheet(`
      <div class="sheet-head"><h2>${existing ? 'Edit expense' : 'Add vehicle expense'}</h2><button class="btn secondary small" data-close>${safeHtml(t('close'))}</button></div>
      <form id="expForm">
        <div class="form-grid">
          <div class="field"><label>Vehicle</label><select id="efVeh">${vehicles.map(v => `<option value="${safeHtml(v.id)}" ${v.id === ex.vehicleId ? 'selected' : ''}>${safeHtml(v.name)}</option>`).join('')}</select></div>
          <div class="field"><label>Category</label><select id="efCat">${EXPENSE_CATEGORIES.map(c => `<option ${ex.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
          <div class="field"><label>Date</label><input id="efDate" type="date" required value="${safeHtml(ex.date)}"></div>
          <div class="field"><label>Amount (₹)</label><input id="efAmt" type="number" step="0.01" min="1" required value="${safeHtml(ex.amount)}"></div>
          <div class="field"><label>Odometer (km)</label><input id="efOdo" type="number" step="0.1" value="${safeHtml(ex.odometer ?? '')}"></div>
          <div class="field"><label>Workshop / vendor</label><input id="efVendor" value="${safeHtml(ex.vendor || '')}"></div>
          <div class="field"><label>Payment method</label><select id="efPay">
            <option value="upi" ${ex.paymentMethod === 'upi' ? 'selected' : ''}>UPI</option>
            <option value="cash" ${ex.paymentMethod === 'cash' ? 'selected' : ''}>Cash</option>
            <option value="credit_card" ${ex.paymentMethod === 'credit_card' ? 'selected' : ''}>Credit card (auto-links txn)</option>
            <option value="debit_card" ${ex.paymentMethod === 'debit_card' ? 'selected' : ''}>Debit card</option>
            <option value="other" ${ex.paymentMethod === 'other' ? 'selected' : ''}>Other</option>
          </select></div>
          <div class="field ${ex.paymentMethod === 'credit_card' ? '' : 'hidden'}" id="efCardWrap"><label>Credit card</label><select id="efCard">${cards.map(c => `<option value="${safeHtml(c.id)}" ${c.id === ex.cardId ? 'selected' : ''}>${safeHtml(c.name)}</option>`).join('')}</select></div>
          <div class="field field-span-2"><label>Notes</label><textarea id="efNotes">${safeHtml(ex.notes || '')}</textarea></div>
          <div class="field field-span-2"><label>Receipt photo (optional)</label><input id="efReceipt" type="file" accept="image/*"></div>
        </div>
        <button class="btn full" type="submit" style="margin-top:12px">Save expense</button>
      </form>
    `);
    sheet.querySelector('#efPay').addEventListener('change', e => {
      sheet.querySelector('#efCardWrap').classList.toggle('hidden', e.target.value !== 'credit_card');
    });
    sheet.querySelector('#expForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      let receiptId = existing?.receiptId || null;
      const file = sheet.querySelector('#efReceipt').files?.[0];
      if (file) {
        const saved = await compressAndSaveReceipt(file);
        if (saved) receiptId = saved.id;
      }
      await saveExpenseAtomic({
        id: existing?.id,
        vehicleId: sheet.querySelector('#efVeh').value,
        category: sheet.querySelector('#efCat').value,
        date: sheet.querySelector('#efDate').value,
        amount: Number(sheet.querySelector('#efAmt').value),
        odometer: sheet.querySelector('#efOdo').value === '' ? null : Number(sheet.querySelector('#efOdo').value),
        vendor: sheet.querySelector('#efVendor').value.trim(),
        paymentMethod: sheet.querySelector('#efPay').value,
        cardId: sheet.querySelector('#efPay').value === 'credit_card' ? sheet.querySelector('#efCard').value : null,
        notes: sheet.querySelector('#efNotes').value.trim(),
        receiptId,
      });
      close();
      await refresh();
      toast('Expense saved');
    });
  }

  // ── Reminder Modal ─────────────────────────────────────────────────────────
  function openReminderModal(remId = null) {
    const st = getState();
    const existing = remId ? st.reminders.find(x => x.id === remId) : null;
    const vehicles = st.vehicles.filter(v => !v.archived || v.id === existing?.vehicleId);
    const rm = existing || {
      vehicleId: vehicles[0]?.id || '', type: 'Servicing', title: '',
      dueDate: '', dueOdometer: '', intervalMonths: '', intervalKm: '',
      lastDoneDate: todayISO(), lastDoneOdometer: '', status: 'active', notes: '',
    };
    openSheet(`
      <div class="sheet-head"><h2>${existing ? 'Edit reminder' : 'Add reminder'}</h2><button class="btn secondary small" data-close>${safeHtml(t('close'))}</button></div>
      <form id="remForm">
        <div class="form-grid">
          <div class="field"><label>Vehicle</label><select id="rmVeh">${vehicles.map(v => `<option value="${safeHtml(v.id)}" ${v.id === rm.vehicleId ? 'selected' : ''}>${safeHtml(v.name)}</option>`).join('')}</select></div>
          <div class="field"><label>Type</label><select id="rmType">${REMINDER_TYPES.map(x => `<option ${rm.type === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
          <div class="field field-span-2"><label>Title</label><input id="rmTitle" required value="${safeHtml(rm.title)}" placeholder="e.g. Annual service, Insurance renewal"></div>
          <div class="field"><label>Due date (fixed)</label><input id="rmDueDate" type="date" value="${safeHtml(rm.dueDate || '')}"></div>
          <div class="field"><label>Due odometer km (fixed)</label><input id="rmDueOdo" type="number" value="${safeHtml(rm.dueOdometer ?? '')}"></div>
          <div class="field"><label>Repeat every (months)</label><input id="rmIntM" type="number" min="1" value="${safeHtml(rm.intervalMonths ?? '')}"></div>
          <div class="field"><label>Repeat every (km)</label><input id="rmIntKm" type="number" min="100" value="${safeHtml(rm.intervalKm ?? '')}"></div>
          <div class="field"><label>Last done date</label><input id="rmLastDate" type="date" value="${safeHtml(rm.lastDoneDate || '')}"></div>
          <div class="field"><label>Last done odometer (km)</label><input id="rmLastOdo" type="number" value="${safeHtml(rm.lastDoneOdometer ?? '')}"></div>
          <div class="field field-span-2"><label>Notes</label><input id="rmNotes" value="${safeHtml(rm.notes || '')}"></div>
        </div>
        <button class="btn full" type="submit" style="margin-top:12px">Save reminder</button>
      </form>
    `);
    sheet.querySelector('#remForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const now = new Date().toISOString();
      await putOne('reminders', {
        ...(existing || {}),
        id: existing?.id || uid('rem'),
        vehicleId: sheet.querySelector('#rmVeh').value,
        type: sheet.querySelector('#rmType').value,
        title: sheet.querySelector('#rmTitle').value.trim(),
        dueDate: sheet.querySelector('#rmDueDate').value,
        dueOdometer: sheet.querySelector('#rmDueOdo').value === '' ? null : Number(sheet.querySelector('#rmDueOdo').value),
        intervalMonths: sheet.querySelector('#rmIntM').value === '' ? null : Number(sheet.querySelector('#rmIntM').value),
        intervalKm: sheet.querySelector('#rmIntKm').value === '' ? null : Number(sheet.querySelector('#rmIntKm').value),
        lastDoneDate: sheet.querySelector('#rmLastDate').value,
        lastDoneOdometer: Number(sheet.querySelector('#rmLastOdo').value) || 0,
        status: existing?.status || 'active',
        notes: sheet.querySelector('#rmNotes').value.trim(),
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      });
      close();
      await refresh();
      toast('Reminder saved');
    });
  }

  // ── Document Modal (Insurance / PUC / RC / Fitness / Licence) ──────────────
  function openDocModal(docId = null) {
    const st = getState();
    const existing = docId ? st.vehicleDocuments.find(x => x.id === docId) : null;
    const vehicles = st.vehicles.filter(v => !v.archived || v.id === existing?.vehicleId);
    const d = existing || { vehicleId: vehicles[0]?.id || '', type: 'Insurance', customName: '', expiryDate: '', notes: '' };
    openSheet(`
      <div class="sheet-head"><h2>${existing ? 'Edit document' : 'Add vehicle document'}</h2><button class="btn secondary small" data-close>${safeHtml(t('close'))}</button></div>
      <form id="docForm">
        <div class="form-grid">
          <div class="field"><label>Vehicle</label><select id="dfVeh">${vehicles.map(v => `<option value="${safeHtml(v.id)}" ${v.id === d.vehicleId ? 'selected' : ''}>${safeHtml(v.name)}</option>`).join('')}</select></div>
          <div class="field"><label>Document type</label><select id="dfType">${DOCUMENT_TYPES.map(x => `<option ${d.type === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
          <div class="field"><label>Custom name (if Other)</label><input id="dfName" value="${safeHtml(d.customName || '')}"></div>
          <div class="field"><label>Expiry date</label><input id="dfExp" type="date" required value="${safeHtml(d.expiryDate || '')}"></div>
          <div class="field field-span-2"><label>Policy / Certificate / Notes</label><input id="dfNotes" value="${safeHtml(d.notes || '')}"></div>
        </div>
        <button class="btn full" type="submit" style="margin-top:12px">Save document</button>
      </form>
    `);
    sheet.querySelector('#docForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const now = new Date().toISOString();
      await putOne('vehicleDocuments', {
        ...(existing || {}),
        id: existing?.id || uid('doc'),
        vehicleId: sheet.querySelector('#dfVeh').value,
        type: sheet.querySelector('#dfType').value,
        customName: sheet.querySelector('#dfName').value.trim(),
        expiryDate: sheet.querySelector('#dfExp').value,
        notes: sheet.querySelector('#dfNotes').value.trim(),
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      });
      close();
      await refresh();
      toast('Document saved');
    });
  }

  // ── Statement Payment Modal ────────────────────────────────────────────────
  function openStatementModal(card, cycleStart, computedSpend) {
    const st = getState();
    const id = `stmt_${card.id}_${cycleStart}`;
    const existing = st.cardStatements.find(s => s.id === id);
    const bounds = cycleBounds(cycleStart, card.cycleStartDay);
    const dueDefault = existing?.dueDate || (() => {
      const dt = new Date(bounds.end + 'T00:00:00');
      dt.setDate(dt.getDate() + (Number(card.dueDayOffset) || 20));
      return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    })();
    const billed = existing?.billedAmount != null ? existing.billedAmount : computedSpend;
    openSheet(`
      <div class="sheet-head"><h2>Statement · ${safeHtml(card.name)}</h2><button class="btn secondary small" data-close>${safeHtml(t('close'))}</button></div>
      <p class="sub">Billing cycle: <b>${safeHtml(bounds.label)}</b> · Tracked spend: <b>${fmtMoney(computedSpend)}</b></p>
      <form id="stmtForm">
        <div class="form-grid">
          <div class="field"><label>Statement billed amount (₹)</label><input id="stBilled" type="number" step="0.01" value="${safeHtml(billed)}"></div>
          <div class="field"><label>Paid amount (₹)</label><input id="stPaid" type="number" step="0.01" value="${safeHtml(existing?.paidAmount ?? 0)}"></div>
          <div class="field"><label>Payment due date</label><input id="stDue" type="date" value="${safeHtml(dueDefault)}"></div>
          <div class="field"><label>Paid date</label><input id="stPaidDate" type="date" value="${safeHtml(existing?.paidDate || '')}"></div>
          <div class="field"><label>Status</label><select id="stStatus">
            ${['open', 'generated', 'partial', 'paid'].map(s => `<option value="${s}" ${(existing?.status || 'generated') === s ? 'selected' : ''}>${s.toUpperCase()}</option>`).join('')}
          </select></div>
          <div class="field"><label>Notes</label><input id="stNotes" value="${safeHtml(existing?.notes || '')}"></div>
        </div>
        <div class="actions" style="margin-top:12px">
          <button type="button" class="btn secondary" id="stMarkFull">Mark fully paid</button>
          <button class="btn" type="submit" style="flex:1">Save statement</button>
        </div>
      </form>
    `);
    sheet.querySelector('#stMarkFull').addEventListener('click', () => {
      sheet.querySelector('#stPaid').value = sheet.querySelector('#stBilled').value;
      sheet.querySelector('#stStatus').value = 'paid';
      sheet.querySelector('#stPaidDate').value = todayISO();
    });
    sheet.querySelector('#stmtForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      await putOne('cardStatements', {
        id,
        cardId: card.id,
        cycleStart: bounds.start,
        cycleEnd: bounds.end,
        statementDate: bounds.end,
        dueDate: sheet.querySelector('#stDue').value,
        billedAmount: Number(sheet.querySelector('#stBilled').value) || 0,
        paidAmount: Number(sheet.querySelector('#stPaid').value) || 0,
        status: sheet.querySelector('#stStatus').value,
        paidDate: sheet.querySelector('#stPaidDate').value || null,
        notes: sheet.querySelector('#stNotes').value.trim(),
      });
      close();
      await refresh();
      toast('Statement updated');
    });
  }

  // ── Receipt Lightbox ───────────────────────────────────────────────────────
  async function openReceiptModal(receiptId) {
    const rec = await getOne('receipts', receiptId);
    if (!rec?.blob) { toast('Receipt image not found'); return; }
    const url = URL.createObjectURL(rec.blob);
    openSheet(`
      <div class="sheet-head"><h2>Receipt</h2><button class="btn secondary small" data-close>${safeHtml(t('close'))}</button></div>
      <div style="text-align:center"><img src="${url}" alt="Receipt" style="border-radius:12px;max-height:70vh"></div>
    `);
    const cleanup = () => URL.revokeObjectURL(url);
    sheet.querySelector('[data-close]')?.addEventListener('click', cleanup, { once: true });
  }

  // ── Safe Import Preview Modal ──────────────────────────────────────────────
  function openImportPreviewModal(preview, onApply) {
    const rows = Object.entries(preview.summary).map(([k, v]) => `
      <tr>
        <td>${safeHtml(k)}</td>
        <td class="num">${v.incoming}</td>
        <td class="num" style="color:var(--green)"><b>+${v.added}</b></td>
        <td class="num">${v.skipped}</td>
        <td class="num" style="color:${v.possibleDup ? 'var(--amber)' : 'var(--muted)'}">${v.possibleDup}</td>
      </tr>
    `).join('');
    openSheet(`
      <div class="sheet-head"><h2>Import Preview · ${safeHtml(preview.sourceLabel)}</h2><button class="btn secondary small" data-close>${safeHtml(t('cancel'))}</button></div>
      <p class="sub">Mode: <b>${preview.mode === 'replace' ? 'Replace all data' : 'Safe Merge (keeps existing records)'}</b>. Nothing has been written yet.</p>
      <div class="table-wrap" style="margin:10px 0">
        <table class="data-tbl">
          <thead><tr><th>Store</th><th class="num">In file</th><th class="num">To add</th><th class="num">Skipped ID</th><th class="num">Likely dup</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="5">No records found.</td></tr>'}</tbody>
        </table>
      </div>
      <div class="hint">${preview.mode === 'replace'
        ? 'Replace mode will clear current records first. Export a JSON backup before proceeding.'
        : 'Existing records are never silently overwritten. Matching IDs are skipped safely.'}</div>
      <div class="actions" style="justify-content:flex-end;margin-top:14px">
        <button class="btn secondary" data-close>${safeHtml(t('cancel'))}</button>
        <button class="btn" id="impConfirm">Confirm Import</button>
      </div>
    `);
    sheet.querySelector('#impConfirm').addEventListener('click', async () => {
      await onApply();
      close();
    });
  }

  return {
    openSheet, close, openMoreMenu, confirmDelete,
    openRefillModal, openCardTxnModal, openVehicleModal,
    openExpenseModal, openReminderModal, openDocModal,
    openStatementModal, openReceiptModal, openImportPreviewModal,
  };
}
