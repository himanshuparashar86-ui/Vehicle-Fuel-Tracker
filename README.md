# Fuel & Card Tracker

Offline-first Android-ready Progressive Web App (PWA) integrating **Fuel Log** vehicle/mileage/reminder tracking with **Fuel Tracker** SBI BPCL Octane credit-card billing-cycle and reward-points tracking.

## Features
- **8 Integrated Views:** Dashboard, Vehicles, Fuel Log (Refills & Expenses), Credit Cards, Transactions, Reports, Reminders (Maintenance & Documents), Settings.
- **Single-Source-of-Truth Linking:** Credit-card fuel refills create/update **exactly one** linked card transaction atomically. Cash/UPI/Debit/Other refills create zero card transactions. Non-fuel card transactions stay strictly inside Credit Cards.
- **SBI BPCL Octane Rules Preserved:**
  - `Himanshu SBI Fuel`: 12th–11th billing cycle (statement date 11th)
  - `Richa SBI Fuel Card`: 23rd–22nd billing cycle (statement date 22nd)
  - `BPCL POS` eligible vs `RuPay UPI (excluded)` distinction
  - 25 pts / ₹100 (cap 2,500 pts/cycle), 1% surcharge waiver (cap ₹4,000/txn, ₹100/cycle), carry-forward points wallet & redemptions
  - Statement & payment tracking per billing cycle
- **Mileage & Vehicle Tracking:** Full-tank and low-fuel-light reference methods, `missedBefore` reset flag, Petrol + CNG (`L` / `kg`) support, cost per km, and honest `Insufficient data` display.
- **Safe Migration & Backups:**
  - Read-only auto-detection of legacy `FuelTrackerDB_v1` (same origin; never modifies or deletes the original DB)
  - Auto-detecting importer with preview diff for: Unified v2 JSON, Fuel Tracker v1 JSON, Fuel Log backup JSON (`fuellog-backup`), Fuel Log refuels/expenses CSV
  - Manual JSON backup, weekly auto-snapshot reminder, phone-to-phone transfer via Web Share / download, CSV exports, printable reports
- **Mobile-first Dark/Light Theme & EN/HI Localization.** Zero build step, zero external runtime dependencies.

## Deployment (GitHub Pages)
Push this directory to a GitHub repository and enable **Settings → Pages → Deploy from branch (`main`, `/ (root)`)**.

## Running Unit Tests
```bash
node --test tests/core.test.mjs
```

## Notes
- Built clean-room as a zero-dependency web PWA. Provides backup file interoperability with exported `Fuel Tracker` JSON and `Fuel Log` (`fuellog-backup` / CSV) files. No source code or assets from `mrtanmaypandey/fuel-log` are copied.
