const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'meetings.db'));

// Enable WAL mode for better concurrent reads
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Create tables
db.exec(`
  CREATE TABLE IF NOT EXISTS meetings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    date TEXT NOT NULL,
    status TEXT DEFAULT 'draft',
    summary TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS agenda_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    meeting_id INTEGER NOT NULL,
    parent_id INTEGER DEFAULT NULL,
    title TEXT NOT NULL,
    notes TEXT DEFAULT '',
    sort_order INTEGER DEFAULT 0,
    ai_summary TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
    FOREIGN KEY (parent_id) REFERENCES agenda_items(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agenda_item_id INTEGER NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('text', 'photo', 'audio', 'transcription')),
    content TEXT DEFAULT '',
    file_path TEXT DEFAULT '',
    author TEXT DEFAULT 'Anonyme',
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (agenda_item_id) REFERENCES agenda_items(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT DEFAULT ''
  );
`);

// Migration: add parent_id if missing (existing DBs)
try {
  db.prepare("SELECT parent_id FROM agenda_items LIMIT 1").get();
} catch (e) {
  db.exec("ALTER TABLE agenda_items ADD COLUMN parent_id INTEGER DEFAULT NULL REFERENCES agenda_items(id) ON DELETE CASCADE");
  console.log('📦 Migration: added parent_id to agenda_items');
}

module.exports = db;
