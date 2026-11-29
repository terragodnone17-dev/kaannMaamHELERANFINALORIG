/**
 * Aqua Nhoy - Water Refilling Station Management System (WRSMS)
 * ISO/IEC/IEEE 29148 Compliant Relational SQLite Database Layer
 * 
 * Powered by genuine SQLite 3 engine (via WebAssembly sql.js)
 * Enforces PRAGMA foreign_keys = ON, parameterized statements, and transactions.
 * All monetary calculations use integer centavos (NFR-QUAL-02).
 */

const Currency = {
  toCentavos: (pesos) => {
    if (pesos === null || pesos === undefined || isNaN(pesos)) return 0;
    return Math.round(Number(pesos) * 100);
  },
  toPesos: (centavos) => {
    if (!centavos) return 0;
    return Number(centavos) / 100;
  },
  formatPHP: (centavos) => {
    const p = Currency.toPesos(centavos);
    return '₱' + p.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
};

const DateTimeUtil = {
  nowISO: () => new Date().toISOString(),
  todayDateStr: () => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  },
  formatDateTime: (isoStr) => {
    if (!isoStr) return '-';
    try {
      const d = new Date(isoStr);
      return d.toLocaleString('en-PH', {
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true
      });
    } catch {
      return isoStr;
    }
  },
  formatDate: (isoOrDateStr) => {
    if (!isoOrDateStr) return '-';
    try {
      const d = new Date(isoOrDateStr);
      return d.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: '2-digit' });
    } catch {
      return isoOrDateStr;
    }
  },
  toDateOnlyStr: (isoOrDateStr) => {
    if (!isoOrDateStr) return '';
    if (typeof isoOrDateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(isoOrDateStr)) {
      return isoOrDateStr;
    }
    try {
      const d = new Date(isoOrDateStr);
      if (isNaN(d.getTime())) return String(isoOrDateStr).split('T')[0];
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    } catch {
      return String(isoOrDateStr).split('T')[0];
    }
  }
};

if (typeof window !== 'undefined') {
  window.Currency = Currency;
  window.DateTimeUtil = DateTimeUtil;
}

const WRSMSStorage = {
  openIDB: function() {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') {
        return resolve(null);
      }
      try {
        const req = indexedDB.open('WRSMS_SQLite_Storage', 1);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('sqlite_binary')) {
            db.createObjectStore('sqlite_binary');
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  },

  loadBinary: async function() {
    try {
      const idb = await this.openIDB();
      if (idb) {
        const data = await new Promise((resolve) => {
          try {
            const tx = idb.transaction('sqlite_binary', 'readonly');
            const store = tx.objectStore('sqlite_binary');
            const req = store.get('current_db');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
          } catch {
            resolve(null);
          }
        });
        if (data && data instanceof Uint8Array && data.byteLength > 0) {
          return data;
        }
      }
    } catch (err) {
      console.warn('IndexedDB read failed, falling back to localStorage:', err);
    }

    // Fallback: localStorage
    try {
      if (typeof localStorage !== 'undefined') {
        const savedData = localStorage.getItem('wrsms_sqlite_binary_store');
        if (savedData) {
          const binaryStr = atob(savedData);
          const len = binaryStr.length;
          const bytes = new Uint8Array(len);
          for (let i = 0; i < len; i++) {
            bytes[i] = binaryStr.charCodeAt(i);
          }
          return bytes;
        }
      }
    } catch (err) {
      console.warn('localStorage read failed:', err);
    }
    return null;
  },

  saveBinary: async function(bytes) {
    const idb = await this.openIDB();
    if (idb) {
      try {
        await new Promise((resolve, reject) => {
          const tx = idb.transaction('sqlite_binary', 'readwrite');
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error || new Error('SQLite storage transaction aborted.'));
          tx.objectStore('sqlite_binary').put(bytes, 'current_db');
        });
      } finally {
        idb.close();
      }
      return;
    }

    if (typeof localStorage === 'undefined') {
      throw new Error('No local storage is available for the SQLite database.');
    }
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    localStorage.setItem('wrsms_sqlite_binary_store', btoa(binary));
  }
};

class WRSMSDatabase {
  constructor() {
    this.sqliteDB = null;
    this.isReady = false;
    this.transactionDepth = 0;
    this.primaryKeys = {
      Admin_Account: 'admin_id',
      Customers: 'customer_id',
      Products: 'product_id',
      Orders: 'order_id',
      Order_Items: 'order_item_id',
      Payments: 'payment_id',
      Cash_Refunds: 'refund_id',
      Customer_Account_Ledger: 'entry_id',
      Container_Ledger: 'container_entry_id',
      Inventory_Movements: 'movement_id',
      Delivery_Riders: 'rider_id',
      Delivery_Trips: 'trip_id',
      Delivery_Trip_Orders: 'trip_order_id',
      Expenses: 'expense_id',
      Cash_Closings: 'closing_id',
      Audit_Logs: 'log_id',
      Backup_History: 'backup_id'
    };
    this.tables = Object.keys(this.primaryKeys);
  }

  async init() {
    if (typeof initSqlJs === 'undefined') {
      console.warn('SQLite WebAssembly module not found in global scope. Ensure js/sql-wasm.js is loaded.');
    }

    let SQL = null;
    let wasmBinary = null;

    // Check if wasm binary was loaded via inline script (bypasses browser file:/// CORS blocks completely)
    if (typeof window !== 'undefined' && window.SQL_WASM_BASE64) {
      try {
        const binStr = atob(window.SQL_WASM_BASE64);
        const len = binStr.length;
        wasmBinary = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
          wasmBinary[i] = binStr.charCodeAt(i);
        }
      } catch (err) {
        console.warn('Failed decoding inline SQLite WebAssembly binary:', err);
      }
    }

    if (wasmBinary) {
      // In-memory binary instantiation: no fetch() call made by browser, 100% offline & file:// CORS safe
      SQL = await initSqlJs({ wasmBinary });
    } else {
      try {
        SQL = await initSqlJs({
          locateFile: file => {
            if (typeof window !== 'undefined' && window.__SQL_WASM_PATH__) {
              return window.__SQL_WASM_PATH__;
            }
            if (typeof process !== 'undefined' && process.versions && process.versions.node) {
              try {
                const path = require('path');
                const fs = require('fs');
                const candidates = [
                  path.join(__dirname || '', file),
                  path.join(__dirname || '', 'js', file),
                  path.join(process.cwd(), 'js', file),
                  path.join('C:/Users/User/Downloads/downloaded from edge/lab2act/mco prototype/wrsms fix user login original - Copy/js', file)
                ];
                for (const c of candidates) {
                  if (fs.existsSync(c)) return c;
                }
              } catch {}
            }
            return `js/${file}`;
          }
        });
      } catch (localErr) {
        console.warn('Failed loading local WebAssembly module js/sql-wasm.wasm, falling back to CDN:', localErr);
        SQL = await initSqlJs({
          locateFile: file => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.8.0/${file}`
        });
      }
    }

    this.SQL = SQL;
    this.writeQueue = Promise.resolve();

    // Load persisted binary database image
    const savedBytes = await WRSMSStorage.loadBinary();
    if (savedBytes && savedBytes.length > 0) {
      this.sqliteDB = new SQL.Database(savedBytes);
    } else {
      this.sqliteDB = new SQL.Database();
      this.executeDDL();
      await this.transaction(db => db.seedInitialData());
    }

    // Apply the canonical schema on every startup. CREATE ... IF NOT EXISTS
    // preserves existing records while ensuring missing tables/indexes are created.
    // Note: SQLite does not retrofit CHECK/FK constraints onto existing tables;
    // those require a deliberate table-rebuild migration.
    this.executeDDL();

    // Enforce SQLite Foreign Key constraints
    this.sqliteDB.run('PRAGMA foreign_keys = ON;');

// Removed the previous amount/text-based automatic cleanup because it could
    // delete legitimate customer payment and ledger records.

    await this.persist();
    this.isReady = true;
    return this;
  }

  exportBinary() {
    try {
      return this.sqliteDB.export();
    } finally {
      // sql.js reopens its SQLite connection during export and resets PRAGMAs.
      this.sqliteDB.run('PRAGMA foreign_keys = ON;');
    }
  }

  async persist() {
    const bytes = this.exportBinary();
    try {
      await WRSMSStorage.saveBinary(bytes);
    } catch (error) {
      throw new Error('Could not save the database to local storage.', { cause: error });
    }
    this.savedBytes = bytes;
  }

  ensureDeliveryFeeColumn() {
    const columns = this.sqliteDB.exec('PRAGMA table_info(Orders);')[0].values;
    if (!columns.some(column => column[1] === 'delivery_fee')) {
      this.sqliteDB.run("ALTER TABLE Orders ADD COLUMN delivery_fee INTEGER NOT NULL DEFAULT 0 CHECK(typeof(delivery_fee) = 'integer' AND delivery_fee >= 0 AND (order_type = 'Delivery' OR delivery_fee = 0));");
    }
  }

  ensureTripContainerColumns() {
    const columns = new Set(this.sqliteDB.exec('PRAGMA table_info(Delivery_Trips)')[0].values.map(column => column[1]));
    for (const name of ['returned_containers', 'unreturned_containers', 'damaged_containers']) {
      if (!columns.has(name)) {
        this.sqliteDB.run(`ALTER TABLE Delivery_Trips ADD COLUMN ${name} INTEGER
          CHECK(${name} IS NULL OR (typeof(${name}) = 'integer' AND ${name} >= 0));`);
      }
    }
  }

  executeDDL() {
    // Keep this DDL synchronized with the repository's schema.sql.
    // schema.sql is the human-readable source of truth; this embedded copy
    // allows the app to initialize offline, including when opened via file://.
    this.sqliteDB.run(`
-- =============================================================================
-- Aqua Nhoy - Water Refilling Station Management System (WRSMS)
-- Relational Database DDL Specification (ISO/IEC/IEEE 29148 Standard Compliant)
-- Engine: SQLite 3.x with Foreign Keys Enabled
-- Monetary convention: Integer centavos (1 PHP = 100 Centavos)
-- =============================================================================

PRAGMA foreign_keys = ON;

-- 1. Admin Account (Single Administrator Account, Salted Cryptographic Hash)
CREATE TABLE IF NOT EXISTS Admin_Account (
    admin_id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    full_name TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
    created_at TEXT NOT NULL,
    last_login_at TEXT
);

-- 2. Customers (Operational directory, not login users)
CREATE TABLE IF NOT EXISTS Customers (
    customer_id INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name TEXT NOT NULL,
    phone TEXT,
    customer_type TEXT NOT NULL CHECK(customer_type IN ('Household', 'Commercial', 'Dealer')),
    address TEXT NOT NULL,
    landmark TEXT,
    credit_limit INTEGER NOT NULL DEFAULT 0 CHECK(credit_limit >= 0),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
    created_at TEXT NOT NULL
);

-- 3. Products & Pricing Catalog
CREATE TABLE IF NOT EXISTS Products (
    product_id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('Refill', 'Bottled Water', 'Container', 'Accessory')),
    unit TEXT NOT NULL,
    unit_price INTEGER NOT NULL CHECK(unit_price >= 0),
    tracks_stock INTEGER NOT NULL DEFAULT 1 CHECK(tracks_stock IN (0, 1)),
    minimum_stock INTEGER NOT NULL DEFAULT 10 CHECK(minimum_stock >= 0),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1))
);

-- 4. Orders
CREATE TABLE IF NOT EXISTS Orders (
    order_id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_number TEXT NOT NULL UNIQUE,
    customer_id INTEGER REFERENCES Customers(customer_id) ON UPDATE CASCADE ON DELETE RESTRICT,
    order_type TEXT NOT NULL CHECK(order_type IN ('Walk-In', 'Delivery')),
    order_status TEXT NOT NULL CHECK(order_status IN ('Pending', 'Preparing', 'Dispatched', 'Completed', 'Cancelled')),
    payment_status TEXT NOT NULL CHECK(payment_status IN ('Paid', 'On-Account', 'Pending COD')),
    subtotal INTEGER NOT NULL CHECK(subtotal >= 0),
    discount INTEGER NOT NULL DEFAULT 0 CHECK(discount >= 0),
    discount_reason TEXT,
    delivery_fee INTEGER NOT NULL DEFAULT 0 CHECK(typeof(delivery_fee) = 'integer' AND delivery_fee >= 0 AND (order_type = 'Delivery' OR delivery_fee = 0)),
    total_amount INTEGER NOT NULL CHECK(total_amount >= 0),
    created_at TEXT NOT NULL,
    notes TEXT
);

-- 5. Order Line Items (Historical prices locked at point of sale)
CREATE TABLE IF NOT EXISTS Order_Items (
    order_item_id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES Orders(order_id) ON UPDATE CASCADE ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES Products(product_id) ON UPDATE CASCADE ON DELETE RESTRICT,
    quantity INTEGER NOT NULL CHECK(quantity > 0),
    unit_price_at_sale INTEGER NOT NULL CHECK(unit_price_at_sale >= 0),
    line_total INTEGER NOT NULL CHECK(line_total >= 0),
    swap_type TEXT NOT NULL CHECK(swap_type IN ('swap_1to1', 'borrow_deposit', 'purchase_new', 'no_container', 'none')),
    deposit_amount INTEGER NOT NULL DEFAULT 0 CHECK(deposit_amount >= 0)
);

-- 6. Payments (Physical Cash Inflow Only)
CREATE TABLE IF NOT EXISTS Payments (
    payment_id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER REFERENCES Orders(order_id) ON UPDATE CASCADE ON DELETE SET NULL,
    customer_id INTEGER REFERENCES Customers(customer_id) ON UPDATE CASCADE ON DELETE SET NULL,
    transaction_type TEXT NOT NULL CHECK(transaction_type IN ('cash_sale', 'delivery_cod', 'account_collection', 'container_deposit', 'deposit_refund')),
    amount INTEGER NOT NULL CHECK(amount >= 0),
    cash_tendered INTEGER NOT NULL CHECK(cash_tendered >= 0),
    change_due INTEGER NOT NULL DEFAULT 0 CHECK(change_due >= 0),
    received_at TEXT NOT NULL,
    reference_note TEXT
);

-- 7. Customer Account Ledger (Receivables & Collections Tracking)
CREATE TABLE IF NOT EXISTS Customer_Account_Ledger (
    entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL REFERENCES Customers(customer_id) ON UPDATE CASCADE ON DELETE CASCADE,
    order_id INTEGER REFERENCES Orders(order_id) ON UPDATE CASCADE ON DELETE SET NULL,
    entry_type TEXT NOT NULL CHECK(entry_type IN ('charge', 'cash_collection', 'adjustment')),
    debit_amount INTEGER NOT NULL DEFAULT 0 CHECK(debit_amount >= 0),
    credit_amount INTEGER NOT NULL DEFAULT 0 CHECK(credit_amount >= 0),
    entry_date TEXT NOT NULL,
    notes TEXT
);

-- 8. Container Ledger (Traceable Custody & Swap Movements)
CREATE TABLE IF NOT EXISTS Container_Ledger (
    container_entry_id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER REFERENCES Customers(customer_id) ON UPDATE CASCADE ON DELETE SET NULL,
    order_id INTEGER REFERENCES Orders(order_id) ON UPDATE CASCADE ON DELETE SET NULL,
    movement_type TEXT NOT NULL CHECK(movement_type IN ('swap_1to1', 'borrow_issued', 'return_received', 'order_issue', 'held_adjustment', 'manual_adjustment', 'damaged', 'deposit_collected', 'deposit_refunded')),
    qty_issued INTEGER NOT NULL DEFAULT 0 CHECK(qty_issued >= 0),
    qty_returned INTEGER NOT NULL DEFAULT 0 CHECK(qty_returned >= 0),
    deposit_amount INTEGER NOT NULL DEFAULT 0 CHECK(deposit_amount >= 0),
    entry_date TEXT NOT NULL,
    notes TEXT
);

-- 9. Inventory Movements (Stock In/Out Audit Trail)
CREATE TABLE IF NOT EXISTS Inventory_Movements (
    movement_id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL REFERENCES Products(product_id) ON UPDATE CASCADE ON DELETE RESTRICT,
    movement_type TEXT NOT NULL CHECK(movement_type IN ('initial_stock', 'production_refill', 'sale_deduction', 'manual_add', 'manual_subtract', 'damage', 'loss', 'customer_return', 'empty_return', 'empty_manual_add', 'empty_manual_sub', 'container_damage', 'damage_reversal')),
    quantity INTEGER NOT NULL CHECK(quantity > 0),
    related_order_id INTEGER REFERENCES Orders(order_id) ON UPDATE CASCADE ON DELETE SET NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL,
    admin_id INTEGER NOT NULL REFERENCES Admin_Account(admin_id) ON UPDATE CASCADE ON DELETE RESTRICT
);

-- 10. Delivery Riders (Contact directory only, no login accounts)
CREATE TABLE IF NOT EXISTS Delivery_Riders (
    rider_id INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
    notes TEXT
);

-- 11. Delivery Trips (Dispatch Manifests)
CREATE TABLE IF NOT EXISTS Delivery_Trips (
    trip_id INTEGER PRIMARY KEY AUTOINCREMENT,
    rider_id INTEGER NOT NULL REFERENCES Delivery_Riders(rider_id) ON UPDATE CASCADE ON DELETE RESTRICT,
    dispatch_time TEXT NOT NULL,
    return_time TEXT,
    expected_cod INTEGER NOT NULL DEFAULT 0 CHECK(expected_cod >= 0),
    actual_remittance INTEGER NOT NULL DEFAULT 0 CHECK(actual_remittance >= 0),
    variance INTEGER NOT NULL DEFAULT 0,
    returned_containers INTEGER CHECK(typeof(returned_containers) = 'integer' AND returned_containers >= 0 OR returned_containers IS NULL),
    unreturned_containers INTEGER CHECK(typeof(unreturned_containers) = 'integer' AND unreturned_containers >= 0 OR unreturned_containers IS NULL),
    damaged_containers INTEGER CHECK(typeof(damaged_containers) = 'integer' AND damaged_containers >= 0 OR damaged_containers IS NULL),
    trip_status TEXT NOT NULL CHECK(trip_status IN ('dispatched', 'reconciled')),
    notes TEXT
);

-- 12. Delivery Trip Orders (Batch Mapping)
CREATE TABLE IF NOT EXISTS Delivery_Trip_Orders (
    trip_order_id INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id INTEGER NOT NULL REFERENCES Delivery_Trips(trip_id) ON UPDATE CASCADE ON DELETE CASCADE,
    order_id INTEGER NOT NULL REFERENCES Orders(order_id) ON UPDATE CASCADE ON DELETE CASCADE,
    delivery_result TEXT NOT NULL CHECK(delivery_result IN ('dispatched', 'delivered', 'failed', 'returned')),
    quantities_delivered INTEGER NOT NULL DEFAULT 0 CHECK(quantities_delivered >= 0),
    empties_returned INTEGER NOT NULL DEFAULT 0 CHECK(empties_returned >= 0),
    notes TEXT
);

-- 13. Expenses
CREATE TABLE IF NOT EXISTS Cash_Refunds (
    refund_id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER REFERENCES Orders(order_id) ON DELETE SET NULL,
    payment_id INTEGER REFERENCES Payments(payment_id) ON DELETE SET NULL,
    source_reference TEXT,
    amount INTEGER NOT NULL CHECK(typeof(amount) = 'integer' AND amount > 0),
    reason TEXT NOT NULL CHECK(length(trim(reason)) > 0),
    refunded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS Expenses (
    expense_id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL CHECK(category IN ('Supplies', 'Fuel/Delivery', 'Utilities', 'Maintenance', 'Salaries/Allowances', 'Miscellaneous')),
    amount INTEGER NOT NULL CHECK(amount > 0),
    description TEXT NOT NULL,
    expense_date TEXT NOT NULL,
    paid_from_drawer INTEGER NOT NULL DEFAULT 1 CHECK(paid_from_drawer IN (0, 1)),
    admin_id INTEGER NOT NULL REFERENCES Admin_Account(admin_id) ON UPDATE CASCADE ON DELETE RESTRICT
);

-- 14. Cash Closings (Z-Reading Financial Archival)
CREATE TABLE IF NOT EXISTS Cash_Closings (
    closing_id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_date TEXT NOT NULL UNIQUE,
    opening_float INTEGER NOT NULL CHECK(opening_float >= 0),
    cash_receipts INTEGER NOT NULL CHECK(cash_receipts >= 0),
    accepted_rider_remittance INTEGER NOT NULL CHECK(accepted_rider_remittance >= 0),
    account_collections INTEGER NOT NULL CHECK(account_collections >= 0),
    deposits INTEGER NOT NULL CHECK(deposits >= 0),
    cash_refunds INTEGER NOT NULL DEFAULT 0 CHECK(cash_refunds >= 0),
    drawer_expenses INTEGER NOT NULL CHECK(drawer_expenses >= 0),
    expected_cash INTEGER NOT NULL,
    actual_cash INTEGER NOT NULL CHECK(actual_cash >= 0),
    variance INTEGER NOT NULL,
    closed_at TEXT NOT NULL
);

-- 15. Audit Logs (Immutable Traceability)
CREATE TABLE IF NOT EXISTS Audit_Logs (
    log_id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL,
    action_type TEXT NOT NULL,
    entity_name TEXT NOT NULL,
    record_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    before_summary TEXT,
    after_summary TEXT,
    created_at TEXT NOT NULL
);

-- 16. Backup History
CREATE TABLE IF NOT EXISTS Backup_History (
    backup_id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_path TEXT NOT NULL,
    created_at TEXT NOT NULL,
    result TEXT NOT NULL CHECK(result IN ('success', 'failed')),
    notes TEXT
);

-- Performance & Foreign Key Indexing
CREATE INDEX IF NOT EXISTS idx_orders_customer ON Orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON Order_Items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_product ON Order_Items(product_id);
CREATE INDEX IF NOT EXISTS idx_payments_order ON Payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_received ON Payments(received_at);
CREATE INDEX IF NOT EXISTS idx_cust_ledger_cust ON Customer_Account_Ledger(customer_id);
CREATE INDEX IF NOT EXISTS idx_container_ledger_cust ON Container_Ledger(customer_id);
CREATE INDEX IF NOT EXISTS idx_inv_movements_prod ON Inventory_Movements(product_id);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON Expenses(expense_date);
CREATE INDEX IF NOT EXISTS idx_audit_created ON Audit_Logs(created_at);
    `);
    this.ensureDeliveryFeeColumn();
    this.ensureTripContainerColumns();
  }

  // Parameterized Query Helpers
  async getAll(tableName) {
    if (!this.tables.includes(tableName)) throw new Error(`Invalid table: ${tableName}`);
    const stmt = this.sqliteDB.prepare(`SELECT * FROM ${tableName}`);
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    stmt.free();
    return rows;
  }

  async getById(tableName, id) {
    if (!this.tables.includes(tableName)) throw new Error(`Invalid table: ${tableName}`);
    const pk = this.primaryKeys[tableName];
    const stmt = this.sqliteDB.prepare(`SELECT * FROM ${tableName} WHERE ${pk} = ? LIMIT 1`);
    stmt.bind([Number(id)]);
    let record = null;
    if (stmt.step()) {
      record = stmt.getAsObject();
    }
    stmt.free();
    return record;
  }

  async insert(tableName, record) {
    if (this.transactionDepth === 0) return this.transaction(db => db.insert(tableName, record));
    if (!this.tables.includes(tableName)) throw new Error(`Invalid table: ${tableName}`);
    const pk = this.primaryKeys[tableName];
    const keys = Object.keys(record).filter(k => k !== pk);
    const placeholders = keys.map(() => '?').join(', ');
    const values = keys.map(k => record[k] !== undefined ? record[k] : null);

    const sql = `INSERT INTO ${tableName} (${keys.join(', ')}) VALUES (${placeholders})`;
    this.sqliteDB.run(sql, values);

    // Retrieve last inserted ID
    const res = this.sqliteDB.exec('SELECT last_insert_rowid() AS id');
    const newId = res[0].values[0][0];

    const inserted = { ...record, [pk]: newId };
    return inserted;
  }

  async update(tableName, id, updates) {
    if (this.transactionDepth === 0) return this.transaction(db => db.update(tableName, id, updates));
    if (!this.tables.includes(tableName)) throw new Error(`Invalid table: ${tableName}`);
    const pk = this.primaryKeys[tableName];
    const keys = Object.keys(updates).filter(k => k !== pk);
    const setClause = keys.map(k => `${k} = ?`).join(', ');
    const values = keys.map(k => updates[k] !== undefined ? updates[k] : null);
    values.push(Number(id));

    const sql = `UPDATE ${tableName} SET ${setClause} WHERE ${pk} = ?`;
    this.sqliteDB.run(sql, values);

    return await this.getById(tableName, id);
  }

  async delete(tableName, id) {
    if (this.transactionDepth === 0) return this.transaction(db => db.delete(tableName, id));
    if (!this.tables.includes(tableName)) throw new Error(`Invalid table: ${tableName}`);
    const pk = this.primaryKeys[tableName];
    this.sqliteDB.run(`DELETE FROM ${tableName} WHERE ${pk} = ?`, [Number(id)]);
    return true;
  }

  async clearTable(tableName) {
    if (this.transactionDepth === 0) return this.transaction(db => db.clearTable(tableName));
    if (!this.tables.includes(tableName)) throw new Error(`Invalid table: ${tableName}`);
    this.sqliteDB.run(`DELETE FROM ${tableName}`);
    return true;
  }

  // Serialize top-level writes. Callbacks use their transaction-scoped database.
  transaction(callback) {
    if (this.transactionDepth) {
      throw new Error('Start transactions on the main database only.');
    }
    const pending = this.writeQueue.then(() => this.runTransaction(callback));
    this.writeQueue = pending.catch(() => {});
    return pending;
  }

  async runTransaction(callback) {
    const scopedDB = Object.create(this);
    scopedDB.transactionDepth = 1;
    this.sqliteDB.run('BEGIN IMMEDIATE TRANSACTION;');
    let result;
    try {
      result = await callback(scopedDB);
      this.sqliteDB.run('COMMIT;');
    } catch (error) {
      this.sqliteDB.run('ROLLBACK;');
      throw error;
    }

    try {
      await this.persist();
    } catch (error) {
      if (this.savedBytes) {
        this.sqliteDB.close();
        this.sqliteDB = new this.SQL.Database(this.savedBytes);
        this.sqliteDB.run('PRAGMA foreign_keys = ON;');
      }
      throw error;
    }
    return result;
  }

  // Audit Logging
  async logAudit(actionType, entityName, recordId, reason, beforeSummary = '', afterSummary = '', adminId = 1) {
    return await this.insert('Audit_Logs', {
      admin_id: adminId,
      action_type: actionType,
      entity_name: entityName,
      record_id: recordId ? String(recordId) : 'N/A',
      reason: reason || 'Routine system operation',
      before_summary: typeof beforeSummary === 'object' ? JSON.stringify(beforeSummary) : String(beforeSummary),
      after_summary: typeof afterSummary === 'object' ? JSON.stringify(afterSummary) : String(afterSummary),
      created_at: DateTimeUtil.nowISO()
    });
  }

  // Stock & Inventory Calculations
  async getProductStock(productId) {
    const movements = await this.getAll('Inventory_Movements');
    const pMovements = movements.filter(m => Number(m.product_id) === Number(productId));
    let stock = 0;
    for (const m of pMovements) {
      if (['production_refill', 'initial_stock', 'manual_add', 'customer_return'].includes(m.movement_type)) {
        stock += Number(m.quantity);
      } else if (['sale_deduction', 'damage', 'loss', 'manual_subtract'].includes(m.movement_type)) {
        stock -= Number(m.quantity);
      }
    }
    return stock;
  }

  async getContainerStats() {
    const cLedger = await this.getAll('Container_Ledger');
    const pList = await this.getAll('Products');
    const movements = await this.getAll('Inventory_Movements');

    let customerHeld = 0;
    const customers = await this.getAll('Customers');
    for (const c of customers) {
      customerHeld += await this.getCustomerContainerBalance(c.customer_id);
    }
    const unassignedRows = cLedger.filter(l => !l.customer_id);
    for (const row of unassignedRows) {
      customerHeld += (Number(row.qty_issued) || 0) - (Number(row.qty_returned) || 0);
    }

    let emptyAtStation = 45;
    let damagedLost = 6;
    for (const row of cLedger) {
      if (row.movement_type === 'swap_1to1' || row.movement_type === 'return_received') {
        emptyAtStation += Number(row.qty_returned || 0);
      }
      if (row.movement_type === 'manual_adjustment' && row.order_id) {
        emptyAtStation -= Number(row.qty_issued || 0);
      }
      if (row.movement_type === 'damaged') {
        damagedLost += Number(row.qty_returned || 1);
        emptyAtStation = Math.max(0, emptyAtStation - 1);
      }
    }

    for (const m of movements) {
      if (m.movement_type === 'production_refill') {
        emptyAtStation = Math.max(0, emptyAtStation - Number(m.quantity));
      } else if (m.movement_type === 'empty_return' || m.movement_type === 'empty_manual_add') {
        emptyAtStation += Number(m.quantity);
      } else if (m.movement_type === 'empty_manual_sub') {
        emptyAtStation = Math.max(0, emptyAtStation - Number(m.quantity));
      } else if (m.movement_type === 'damage' || m.movement_type === 'loss' || m.movement_type === 'container_damage') {
        damagedLost += Number(m.quantity);
        emptyAtStation = Math.max(0, emptyAtStation - Number(m.quantity));
      } else if (m.movement_type === 'damage_reversal') {
        damagedLost = Math.max(0, damagedLost - Number(m.quantity));
      }
    }

    let filledAvailable = 0;
    for (const p of pList) {
      if ((p.category || '').toLowerCase() === 'refill' && (p.tracks_stock == 1 || p.tracks_stock === true)) {
        filledAvailable += await this.getProductStock(p.product_id);
      }
    }

    return {
      filledAvailable,
      emptyAtStation: Math.max(0, emptyAtStation),
      customerHeld: Math.max(0, customerHeld),
      damagedLost: Math.max(0, damagedLost)
    };
  }

  async getCustomerBalance(customerId) {
    if (!customerId) return 0;
    const ledger = await this.getAll('Customer_Account_Ledger');
    const rows = ledger.filter(l => Number(l.customer_id) === Number(customerId));
    let balance = 0;
    for (const r of rows) {
      balance += (Number(r.debit_amount) || 0) - (Number(r.credit_amount) || 0);
    }
    return balance;
  }

  async getCustomerContainerBalance(customerId) {
    if (!customerId) return 0;
    const ledger = await this.getAll('Container_Ledger');
    const rows = ledger.filter(l => Number(l.customer_id) === Number(customerId));
    let held = 0;
    for (const r of rows) {
      held += (Number(r.qty_issued) || 0) - (Number(r.qty_returned) || 0);
    }
    return held;
  }

  async generateOrderNumber() {
    const orders = await this.getAll('Orders');
    const today = new Date();
    const ymd = today.getFullYear().toString() +
      String(today.getMonth() + 1).padStart(2, '0') +
      String(today.getDate()).padStart(2, '0');
    const prefix = `ORD-${ymd}-`;

    const existingNums = new Set(orders.map(o => o.order_number));
    let maxSeq = 0;
    for (const o of orders) {
      if (o.order_number && o.order_number.startsWith(prefix)) {
        const tail = o.order_number.slice(prefix.length);
        const parsed = parseInt(tail, 10);
        if (!isNaN(parsed) && parsed > maxSeq) {
          maxSeq = parsed;
        }
      }
    }

    let nextSeq = maxSeq + 1;
    let candidate = `${prefix}${String(nextSeq).padStart(3, '0')}`;
    while (existingNums.has(candidate)) {
      nextSeq++;
      candidate = `${prefix}${String(nextSeq).padStart(3, '0')}`;
    }
    return candidate;
  }

  async seedInitialData() {
    const defaultSalt = 'wrsms_salt_2026';
    const validDefaultHash = (typeof window !== 'undefined' && window.CryptoUtil)
      ? window.CryptoUtil.hashPasswordSync('admin123', defaultSalt)
      : '1af2a8647c86f87c7aab992ff2c095f3b7dc686d2e6b9fb2f626ccc6de4fa824';

    await this.insert('Admin_Account', {
      username: 'admin',
      password_hash: validDefaultHash,
      salt: defaultSalt,
      full_name: 'Station Administrator',
      is_active: 1,
      created_at: DateTimeUtil.nowISO(),
      last_login_at: null
    });

    const initialProducts = [
      { name: '5-Gallon Purified Water Refill (Round Container)', category: 'Refill', unit: '5-Gal Round', unit_price: Currency.toCentavos(30.00), tracks_stock: 1, minimum_stock: 20, is_active: 1 },
      { name: '5-Gallon Purified Water Refill (Slim Container)', category: 'Refill', unit: '5-Gal Slim', unit_price: Currency.toCentavos(30.00), tracks_stock: 1, minimum_stock: 20, is_active: 1 },
      { name: '5-Gallon Alkaline Water Refill', category: 'Refill', unit: '5-Gal Jug', unit_price: Currency.toCentavos(45.00), tracks_stock: 1, minimum_stock: 15, is_active: 1 },
      { name: '5-Gallon Mineral Water Refill', category: 'Refill', unit: '5-Gal Jug', unit_price: Currency.toCentavos(35.00), tracks_stock: 1, minimum_stock: 15, is_active: 1 },
      { name: 'Bottled Water 500ml (Pack of 24)', category: 'Bottled Water', unit: 'Case/24', unit_price: Currency.toCentavos(180.00), tracks_stock: 1, minimum_stock: 10, is_active: 1 },
      { name: 'Bottled Water 350ml (Pack of 24)', category: 'Bottled Water', unit: 'Case/24', unit_price: Currency.toCentavos(140.00), tracks_stock: 1, minimum_stock: 10, is_active: 1 },
      { name: '5-Gallon Blue Slim Container with Handle (New)', category: 'Container', unit: 'Piece', unit_price: Currency.toCentavos(220.00), tracks_stock: 1, minimum_stock: 8, is_active: 1 },
      { name: '5-Gallon Blue Round Container (New)', category: 'Container', unit: 'Piece', unit_price: Currency.toCentavos(240.00), tracks_stock: 1, minimum_stock: 8, is_active: 1 },
      { name: 'Manual Hand Water Dispenser Pump', category: 'Accessory', unit: 'Piece', unit_price: Currency.toCentavos(120.00), tracks_stock: 1, minimum_stock: 5, is_active: 1 },
      { name: 'Sanitary Container Caps & Heat-Shrink Seals (Pack of 50)', category: 'Accessory', unit: 'Pack/50', unit_price: Currency.toCentavos(45.00), tracks_stock: 1, minimum_stock: 12, is_active: 1 }
    ];

    for (const p of initialProducts) {
      await this.insert('Products', p);
    }

    const initialStocks = [
      { product_id: 1, qty: 65 }, { product_id: 2, qty: 50 }, { product_id: 3, qty: 25 },
      { product_id: 4, qty: 30 }, { product_id: 5, qty: 18 }, { product_id: 6, qty: 15 },
      { product_id: 7, qty: 12 }, { product_id: 8, qty: 14 }, { product_id: 9, qty: 10 }, { product_id: 10, qty: 25 }
    ];

    for (const s of initialStocks) {
      await this.insert('Inventory_Movements', {
        product_id: s.product_id,
        movement_type: 'initial_stock',
        quantity: s.qty,
        related_order_id: null,
        reason: 'Initial station inventory count setup',
        created_at: DateTimeUtil.nowISO(),
        admin_id: 1
      });
    }

    const cust1 = await this.insert('Customers', {
      full_name: 'Barangay 12 Health Center',
      phone: '0917-111-2233',
      address: 'Poblacion Community Hall, Main Street',
      landmark: 'Opposite Plaza Gazebo',
      customer_type: 'Commercial',
      credit_limit: Currency.toCentavos(3000.00),
      is_active: 1,
      created_at: DateTimeUtil.nowISO()
    });

    await this.insert('Delivery_Riders', {
      full_name: 'Juan Ramos',
      phone: '0918-555-6677',
      is_active: 1,
      notes: 'Assigned to Trike Delivery Unit 1 (North Sector)'
    });

    await this.logAudit(
      'SYSTEM_INIT',
      'Database',
      'WRSMS_SQLite_v1',
      'Baseline SQLite database initialized successfully'
    );
  }

  // Backup Generation: JSON dump + Physical SQLite .sqlite binary dump
  async generateBackup() {
    const backupData = {
      version: '1.2.0',
      system: 'Water Refilling Station Management System (WRSMS SQLite)',
      exported_at: DateTimeUtil.nowISO(),
      tables: {}
    };

    let sqlDump = `-- ==========================================================\n`;
    sqlDump += `-- WRSMS SQLite Relational Database Dump\n`;
    sqlDump += `-- Generated: ${DateTimeUtil.nowISO()}\n`;
    sqlDump += `-- ==========================================================\n\nPRAGMA foreign_keys = ON;\n\n`;

    for (const tableName of this.tables) {
      const records = await this.getAll(tableName);
      backupData.tables[tableName] = records;

      sqlDump += `-- Table: ${tableName} (${records.length} records)\n`;
      for (const rec of records) {
        const keys = Object.keys(rec);
        const vals = keys.map(k => {
          const v = rec[k];
          if (v === null || v === undefined) return 'NULL';
          if (typeof v === 'number') return v;
          return `'${String(v).replace(/'/g, "''")}'`;
        });
        sqlDump += `INSERT INTO ${tableName} (${keys.join(', ')}) VALUES (${vals.join(', ')});\n`;
      }
      sqlDump += `\n`;
    }

    const fileName = `wrsms_sqlite_backup_${DateTimeUtil.todayDateStr()}_${Date.now()}.json`;
    await this.insert('Backup_History', {
      file_path: fileName,
      created_at: DateTimeUtil.nowISO(),
      result: 'success',
      notes: `SQLite database backup of all 16 tables (${Object.keys(backupData.tables).length} stores)`
    });

    await this.logAudit('BACKUP_CREATED', 'Backup_History', fileName, 'Administrator created SQLite backup dump');

    // Also export the genuine binary .sqlite database
    const sqliteBinary = this.savedBytes.slice();

    return {
      jsonData: JSON.stringify(backupData, null, 2),
      sqlData: sqlDump,
      sqliteBinary,
      fileName
    };
  }

  // Transactional Database Restoration (Supports JSON snapshot and genuine .sqlite / .db binary)
  async restoreFromBackup(input) {
    if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
      const u8 = ArrayBuffer.isView(input)
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : new Uint8Array(input);
      let headerStr = '';
      for (let i = 0; i < 15; i++) {
        headerStr += String.fromCharCode(u8[i]);
      }
      if (!headerStr.startsWith('SQLite format 3')) {
        throw new Error('Selected binary file is not a valid SQLite 3 database.');
      }
      let SQL = null;
      if (typeof window !== 'undefined' && window.SQL_WASM_BASE64) {
        const binStr = atob(window.SQL_WASM_BASE64);
        const len = binStr.length;
        const wasmBinary = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
          wasmBinary[i] = binStr.charCodeAt(i);
        }
        SQL = await initSqlJs({ wasmBinary });
      } else {
        try {
          SQL = await initSqlJs({ locateFile: file => `js/${file}` });
        } catch {
          SQL = await initSqlJs({ locateFile: file => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.8.0/${file}` });
        }
      }
      const testDb = new SQL.Database(u8);
      const checkTables = testDb.exec("SELECT name FROM sqlite_master WHERE type='table';");
      const names = new Set((checkTables[0]?.values || []).map(([name]) => name));
      if (!this.tables.every(name => name === 'Cash_Refunds' || names.has(name)) ||
          testDb.exec('PRAGMA integrity_check;')[0]?.values[0][0] !== 'ok' ||
          testDb.exec('PRAGMA foreign_key_check;').length) {
        testDb.close();
        throw new Error('The SQLite backup is missing required tables or contains invalid records.');
      }
      const restore = this.writeQueue.then(async () => {
        const previous = this.sqliteDB;
        this.sqliteDB = testDb;
        testDb.run('PRAGMA foreign_keys = ON;');
        try {
          this.executeDDL();
          await this.runTransaction(db => db.logAudit(
            'BACKUP_RESTORED', 'Database', 'ALL', 'Successfully restored binary SQLite backup'
          ));
          previous.close();
        } catch (error) {
          this.sqliteDB.close();
          this.sqliteDB = previous;
          throw error;
        }
      });
      this.writeQueue = restore.catch(() => {});
      await restore;
      return true;
    }

    let parsed;
    try {
      parsed = typeof input === 'string' ? JSON.parse(input) : input;
    } catch {
      throw new Error('Invalid JSON format in backup file.');
    }

    if (!parsed?.tables || !this.tables.every(name => Array.isArray(parsed.tables[name]) || (name === 'Cash_Refunds' && parsed.tables[name] === undefined))) {
      throw new Error('Backup file is missing one or more required tables.');
    }

    await this.transaction(async db => {
      for (const tableName of [...this.tables].reverse()) {
        await db.clearTable(tableName);
      }
      for (const tableName of this.tables) {
        const allowedColumns = db.sqliteDB.exec('PRAGMA table_info(' + tableName + ')')[0].values.map(row => row[1]);
        for (const rec of parsed.tables[tableName] ?? []) {
          const keys = Object.keys(rec);
          if (!keys.length || !keys.every(key => allowedColumns.includes(key))) {
            throw new Error('Invalid columns in backup table ' + tableName + '.');
          }
          const placeholders = keys.map(() => '?').join(', ');
          db.sqliteDB.run(
            'INSERT INTO ' + tableName + ' (' + keys.join(', ') + ') VALUES (' + placeholders + ')',
            keys.map(key => rec[key] ?? null)
          );
        }
      }
      await db.logAudit('BACKUP_RESTORED', 'Database', 'ALL', 'Successfully restored JSON backup');
    });
    return true;
  }
}

if (typeof window !== 'undefined') {
  window.wrsmsDB = new WRSMSDatabase();
}