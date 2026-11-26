/**
 * What every server-side operation is handed: the database, who is asking, the clock,
 * and the live-update hub.
 *
 * The clock is injected (`now`), never read directly, so tests can move it a day. "Today"
 * is the local date in the instance's time zone.
 */
import type {Database} from 'bun:sqlite';
import {localDate, localHour} from '../core/time.ts';
import {roleOf, seesExams, type Role} from '../core/permissions.ts';
import {isAgent, type Actor} from '../core/types.ts';
import {recordEvent, type EventEntity, type EventHub} from './events.ts';
import {newId} from './ids.ts';
import {timeZoneOf} from './settings.ts';

export interface AppDeps {
  db: Database;
  hub?: EventHub;
  now: () => string;
  /** The instance's data directory, where assets and backups live. */
  dataDir?: string;
  /** When this server started: with `dataDir`, what `whoami` needs to say whether the backups have stopped. */
  startedAt?: string;
}

export class Ctx {
  readonly db: Database;
  readonly hub: EventHub | undefined;
  readonly now: () => string;
  readonly dataDir: string | undefined;
  readonly startedAt: string | undefined;

  constructor(
    deps: AppDeps,
    readonly actor: Actor,
  ) {
    this.db = deps.db;
    this.hub = deps.hub;
    this.now = deps.now;
    this.dataDir = deps.dataDir;
    this.startedAt = deps.startedAt;
  }

  get isAgent(): boolean {
    return isAgent(this.actor);
  }

  get role(): Role {
    return roleOf(this.actor);
  }

  /** Whether the caller may see checkups and their answers (the learner and the examiner). */
  get seesExams(): boolean {
    return seesExams(this.role);
  }

  get timeZone(): string {
    return timeZoneOf(this.db);
  }

  /** The local date now, as `YYYY-MM-DD`. */
  today(): string {
    return localDate(this.now(), this.timeZone);
  }

  /** The local date of a moment. */
  dayOf(at: string): string {
    return localDate(at, this.timeZone);
  }

  hour(): number {
    return localHour(this.now(), this.timeZone);
  }

  newId(): string {
    return newId(this.now());
  }

  event(entity: EventEntity, entityId: string, change: Record<string, unknown>): void {
    recordEvent(this.db, this.hub, {at: this.now(), actor: this.actor, entity, entity_id: entityId, change});
  }

  /** Run `fn` in one write transaction. */
  write<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate();
  }
}

/** Parse a JSON column, falling back when it is somehow not JSON. */
export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (text === null || text === undefined) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}
