/**
 * Notification center: things that need attention (crashes, threats, BIOS
 * settings, updates, …) collected from the app's own checks, plus errors the
 * app itself ran into. Read and dismissed items are remembered on disk.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { AlertDraft, AlertsState, AppAlert } from '../shared/types';

interface Persisted {
  dismissed: string[];
  read: string[];
  seen: string[];
}

const CAP = 400;
/** "prefix:rest" with only safe characters, so the renderer can send it back (see vAlertId). */
export const alertId = (id: string): string => {
  const [pre = 'misc', ...rest] = id.split(':');
  const p = /^[a-z]{2,10}$/i.test(pre) ? pre : 'misc';
  return `${p}:${rest.join(':').replace(/[^\w:.\-]/g, '_').slice(0, 120) || 'x'}`;
};
const keep = (a: string[]) => a.slice(-CAP);

export class AlertCenter {
  private items: AppAlert[] = [];
  private pushed: AppAlert[] = [];
  private p: Persisted = { dismissed: [], read: [], seen: [] };
  private checkedAt: string | null = null;
  private refreshing: Promise<AlertsState> | null = null;

  constructor(
    private readonly file: string,
    private readonly opts: {
      sources: { name: string; collect: () => Promise<AlertDraft[]> }[];
      onChange: (s: AlertsState) => void;
      /** Alerts never seen before (e.g. for a Windows notification). */
      onNew?: (fresh: AppAlert[]) => void;
    },
  ) {}

  async load(): Promise<void> {
    try {
      const o = JSON.parse(await fs.readFile(this.file, 'utf8')) as Partial<Persisted>;
      const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-CAP) : []);
      this.p = { dismissed: strs(o.dismissed), read: strs(o.read), seen: strs(o.seen) };
    } catch {
      /* first run */
    }
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ dismissed: keep(this.p.dismissed), read: keep(this.p.read), seen: keep(this.p.seen) }));
    await fs.rename(tmp, this.file);
  }

  state(): AlertsState {
    const order = { bad: 0, warn: 1, info: 2 } as const;
    const all = [...this.pushed, ...this.items]
      .filter((a) => !this.p.dismissed.includes(a.id))
      .map((a) => ({ ...a, read: this.p.read.includes(a.id) }))
      .sort((a, b) => Number(a.read) - Number(b.read) || order[a.level] - order[b.level] || Date.parse(b.at) - Date.parse(a.at));
    return { items: all, unread: all.filter((a) => !a.read).length, checkedAt: this.checkedAt };
  }

  private emit(): void {
    this.opts.onChange(this.state());
  }

  /** Remember which alerts were shown, tell the caller about new ones. */
  private announce(list: AppAlert[]): void {
    const fresh = list.filter((a) => !this.p.seen.includes(a.id) && !this.p.dismissed.includes(a.id));
    if (!fresh.length) return;
    this.p.seen = keep([...this.p.seen, ...fresh.map((a) => a.id)]);
    this.opts.onNew?.(fresh);
  }

  /** Ask every source again. Sources that fail keep their previous alerts. */
  refresh(): Promise<AlertsState> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      const next: AppAlert[] = [];
      for (const s of this.opts.sources) {
        try {
          const drafts = await s.collect();
          for (const d of drafts) next.push({ ...d, id: alertId(d.id), read: false, at: d.at ?? new Date().toISOString(), origin: s.name, count: 1 });
        } catch {
          next.push(...this.items.filter((a) => a.origin === s.name));
        }
      }
      this.items = next;
      this.checkedAt = new Date().toISOString();
      this.announce(next);
      await this.save().catch(() => undefined);
      this.emit();
      return this.state();
    })().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  /** An error the app ran into (shown once per distinct message, newest time). */
  pushError(where: string, message: string): void {
    const text = message.replace(/\s+/g, ' ').trim().slice(0, 300) || 'Unknown error';
    const id = `app:${createHash('sha256').update(`${where}|${text}`).digest('hex').slice(0, 12)}`;
    const prev = this.pushed.find((a) => a.id === id);
    const count = (prev?.count ?? 0) + 1;
    const item: AppAlert = { id, level: 'warn', source: 'app', title: 'Something went wrong', detail: `${text}${where ? ` (while: ${where})` : ''}`, at: new Date().toISOString(), action: null, read: false, count, origin: 'app' };
    this.pushed = [item, ...this.pushed.filter((a) => a.id !== id)].slice(0, 20);
    // A repeat makes it unread again.
    this.p.read = this.p.read.filter((x) => x !== id);
    this.p.dismissed = this.p.dismissed.filter((x) => x !== id);
    this.p.seen = this.p.seen.filter((x) => x !== id);
    this.announce(this.pushed.filter((a) => a.id === id));
    this.emit();
  }

  async markRead(ids: string[] | 'all'): Promise<AlertsState> {
    const list = ids === 'all' ? this.state().items.map((a) => a.id) : ids;
    this.p.read = keep([...new Set([...this.p.read, ...list])]);
    await this.save().catch(() => undefined);
    this.emit();
    return this.state();
  }

  async dismiss(id: string): Promise<AlertsState> {
    this.p.dismissed = keep([...this.p.dismissed.filter((x) => x !== id), id]);
    this.pushed = this.pushed.filter((a) => a.id !== id);
    await this.save().catch(() => undefined);
    this.emit();
    return this.state();
  }

  async clearAll(): Promise<AlertsState> {
    const ids = this.state().items.map((a) => a.id);
    this.p.dismissed = keep([...this.p.dismissed, ...ids]);
    this.pushed = [];
    await this.save().catch(() => undefined);
    this.emit();
    return this.state();
  }
}
