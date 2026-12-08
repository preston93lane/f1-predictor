// SQLite storage (built into Node via node:sqlite, no native install needed).
const path = require("node:path");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");

function openDatabase(file = path.join(__dirname, "data", "f1.db")) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS leagues (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      invite_code TEXT NOT NULL UNIQUE,
      owner_id INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS league_members (
      league_id INTEGER NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (league_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS weekend_picks (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      year INTEGER NOT NULL,
      round INTEGER NOT NULL,
      qualifying TEXT NOT NULL,
      race TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, year, round)
    );
    CREATE TABLE IF NOT EXISTS season_picks (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      year INTEGER NOT NULL,
      drivers TEXT NOT NULL,
      constructors TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, year)
    );
    CREATE TABLE IF NOT EXISTS schedule (
      year INTEGER NOT NULL,
      round INTEGER NOT NULL,
      name TEXT NOT NULL,
      race_start TEXT,
      qualifying_start TEXT,
      PRIMARY KEY (year, round)
    );
    CREATE TABLE IF NOT EXISTS entries (
      year INTEGER NOT NULL,
      kind TEXT NOT NULL,
      names TEXT NOT NULL,
      PRIMARY KEY (year, kind)
    );
    CREATE TABLE IF NOT EXISTS session_results (
      year INTEGER NOT NULL,
      round INTEGER NOT NULL,
      session TEXT NOT NULL,
      order_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      PRIMARY KEY (year, round, session)
    );
    CREATE TABLE IF NOT EXISTS season_results (
      year INTEGER NOT NULL,
      kind TEXT NOT NULL,
      order_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      PRIMARY KEY (year, kind)
    );
  `);
  return db;
}

module.exports = { openDatabase };
