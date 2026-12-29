import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Normalized } from './normalize';
import { row } from './normalize';
import { mergeRecord, restoreRecord, type CatalogRecord } from './catalog';
import type { DataWarning } from './http';

const MAX_CACHE_BYTES = 12 * 1024 * 1024;
const CACHE_PREFIX = '{"version":1,"records":[';
const RECORD_BUDGET = MAX_CACHE_BYTES - Buffer.byteLength(CACHE_PREFIX + ']}');
export const INDEX_FILES = { home: 'home-v1.json', channel: 'channels-v1.json' } as const;

export type { CatalogRecord } from './catalog';

/** Real metadata only; URLs stay upstream URLs so app restarts never retain dead proxy handles. */
export class MetadataStore {
  private entries = new Map<string, CatalogRecord>();
  private indexes = new Map<keyof typeof INDEX_FILES, string>();
  private dirty = false;
  private writeChain: Promise<void> = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  readonly ready: Promise<void>;
  constructor(private directory?: string, private warn: (warning: DataWarning) => void = () => {}) {
    this.ready = this.load();
  }

  get(id: string) { return this.entries.get(id); }
  values() { return [...this.entries.values()]; }

  discard(record: Normalized) {
    // A concurrent detail request may already have replaced this search hit.
    if (this.entries.get(record.item.id) !== record) return;
    this.entries.delete(record.item.id);
    this.scheduleSave();
  }

  set(records: Normalized[]) {
    if (!records.length) return;
    for (const value of records) {
      const id = value.item.id;
      const record = mergeRecord(this.entries.get(id), value);
      this.entries.delete(id);
      this.entries.set(id, record);
    }
    while (this.entries.size > 2500) this.entries.delete(this.entries.keys().next().value!);
    this.scheduleSave();
  }

  // Both indexes contain only IDs. Keep the last usable files if saving the
  // records fails, and coalesce channel updates from the same home load.
  saveIndex(kind: keyof typeof INDEX_FILES, body: string) {
    if (!this.directory) return;
    this.indexes.set(kind, body);
    this.scheduleSave();
  }

  private scheduleSave() {
    if (!this.directory) return;
    this.dirty = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, 350);
    this.timer.unref?.();
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.directory) return;
    await this.ready;
    const directory = this.directory;
    this.writeChain = this.writeChain.then(async () => {
      if (!this.dirty) return;
      this.dirty = false;
      const indexes = [...this.indexes];
      const encoded: string[] = [];
      let remaining = RECORD_BUDGET;
      for (const record of [...this.entries.values()].reverse()) {
        const json = JSON.stringify(record);
        const bytes = Buffer.byteLength(json);
        if (bytes > RECORD_BUDGET) continue;
        const cost = bytes + (encoded.length ? 1 : 0);
        if (cost > remaining) break;
        remaining -= cost;
        encoded.push(json);
      }
      const body = CACHE_PREFIX + encoded.reverse().join(',') + ']}';
      await mkdir(directory, { recursive: true });
      const replace = async (name: string, contents: string) => {
        const path = join(directory, name);
        const temporary = `${path}.${process.pid}.tmp`;
        await writeFile(temporary, contents, { encoding: 'utf8', flush: true });
        await rename(temporary, path);
      };
      await replace('metadata-v1.json', body);
      for (const [kind, contents] of indexes) {
        if (this.indexes.get(kind) !== contents) continue;
        try {
          await replace(INDEX_FILES[kind], contents);
          if (this.indexes.get(kind) === contents) this.indexes.delete(kind);
        } catch {
          this.dirty = true;
          this.warn({ code: 'STORAGE', operation: kind + ':save', message: 'Listing cache could not be saved', at: Date.now() });
        }
      }
    }).catch(() => {
      this.dirty = true;
      this.warn({ code: 'STORAGE', operation: 'metadata:save', message: 'Metadata cache could not be saved', at: Date.now() });
    });
    await this.writeChain;
  }

  private async load() {
    if (!this.directory) return;
    try {
      const path = join(this.directory, 'metadata-v1.json');
      if ((await stat(path)).size > MAX_CACHE_BYTES) throw new Error('oversized');
      const content = row(JSON.parse(await readFile(path, 'utf8')));
      if (content.version !== 1 || !Array.isArray(content.records)) throw new Error('invalid cache');
      for (const raw of content.records.slice(-2500)) {
        const record = restoreRecord(raw);
        if (record) this.entries.set(record.item.id, record);
      }
    } catch (error) {
      if (row(error).code !== 'ENOENT') this.warn({ code: 'STORAGE', operation: 'metadata:load', message: 'Metadata cache was invalid or unreadable', at: Date.now() });
    }
  }
}
