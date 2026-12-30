import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { RetryLaterError, errorMessage } from "./errors";
import type { BridgeEvent } from "./types";

// A handler is killed at 30 seconds, so a longer processing window means a
// crashed attempt cannot block its retry for long.
const PROCESSING_STALE_MS = 45 * 1000;

interface StoredEvent {
  id: string;
  type: string;
  item_id: string;
  item_kind: string;
  item_status: string;
  status: "processing" | "done" | "failed";
  thread_id: string | null;
  attempts: number;
  last_error: string | null;
  first_seen_at: number;
  updated_at: number;
}

export interface EventClaim {
  duplicate: boolean;
  threadID: string | null;
}

/**
 * Durable at-least-once dedupe. A completed event is never acted on twice. A
 * concurrent retry is rejected so the sender tries again after the first
 * attempt finishes; a failed or stale attempt is claimable again.
 */
export class EventStore {
  private readonly db: Database;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = FULL");
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec(`
			CREATE TABLE IF NOT EXISTS events (
				id TEXT PRIMARY KEY,
				type TEXT NOT NULL,
				item_id TEXT NOT NULL,
				item_kind TEXT NOT NULL,
				item_status TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('processing', 'done', 'failed')),
				thread_id TEXT,
				attempts INTEGER NOT NULL DEFAULT 1,
				last_error TEXT,
				first_seen_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			)
		`);
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS events_updated_at ON events(updated_at)",
    );
  }

  claim(event: BridgeEvent, now = Date.now()): EventClaim {
    const transaction = this.db.transaction((): EventClaim => {
      const existing = this.db
        .query("SELECT * FROM events WHERE id = ?")
        .get(event.id) as StoredEvent | null;
      if (!existing) {
        this.db
          .query(
            `INSERT INTO events
							(id, type, item_id, item_kind, item_status, status, attempts, first_seen_at, updated_at)
						 VALUES (?, ?, ?, ?, ?, 'processing', 1, ?, ?)`,
          )
          .run(
            event.id,
            event.type,
            event.item.id,
            event.item.kind,
            event.item.status,
            now,
            now,
          );
        return { duplicate: false, threadID: null };
      }
      if (existing.status === "done") {
        return { duplicate: true, threadID: existing.thread_id };
      }
      if (
        existing.status === "processing" &&
        now - existing.updated_at < PROCESSING_STALE_MS
      ) {
        throw new RetryLaterError("event is already being processed");
      }
      this.db
        .query(
          `UPDATE events
					 SET type = ?, item_id = ?, item_kind = ?, item_status = ?, status = 'processing',
					     attempts = attempts + 1, last_error = NULL, updated_at = ?
					 WHERE id = ?`,
        )
        .run(
          event.type,
          event.item.id,
          event.item.kind,
          event.item.status,
          now,
          event.id,
        );
      return { duplicate: false, threadID: existing.thread_id };
    });
    return transaction.immediate();
  }

  setThreadID(eventID: string, threadID: string, now = Date.now()): void {
    this.db
      .query("UPDATE events SET thread_id = ?, updated_at = ? WHERE id = ?")
      .run(threadID, now, eventID);
  }

  finish(eventID: string, now = Date.now()): void {
    this.db
      .query(
        `UPDATE events
				 SET status = 'done', last_error = NULL, updated_at = ?
				 WHERE id = ?`,
      )
      .run(now, eventID);
  }

  fail(eventID: string, error: unknown, now = Date.now()): void {
    this.db
      .query(
        `UPDATE events
				 SET status = 'failed', last_error = ?, updated_at = ?
				 WHERE id = ?`,
      )
      .run(errorMessage(error).slice(0, 500), now, eventID);
  }

  close(): void {
    this.db.close();
  }
}
