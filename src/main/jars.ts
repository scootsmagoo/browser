import { session, type Session } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from './store.ts';

/** One cookie jar: all the storage one site gets. */
export interface Jar { name: string; site: string; session: Session }

/**
 * Every site gets a jar of its own, shared by all tabs and thrown away when the last tab that has been there closes.
 * Keeping a site promotes the jar it is in right now, so the login that was just made survives without copying anything.
 *
 * Jars are on disk while they live (a kept one has to be), so a crash can leave some behind: sweep() removes them at start.
 */
export class Jars {
  store: Store;
  dir: string;
  setup: (jar: Jar) => void;
  #open = new Map<string, Jar>();
  #loose = new Map<string, Jar>();

  constructor(store: Store, userData: string, setup: (jar: Jar) => void) {
    this.store = store; this.dir = join(userData, 'Partitions'); this.setup = setup;
  }
  #make(name: string, site: string) {
    let jar = this.#open.get(name);
    if (!jar) {
      jar = { name, site, session: session.fromPartition('persist:' + name) };
      this.#open.set(name, jar);
      this.setup(jar);
    }
    return jar;
  }
  isKept(jar: Jar) { return this.store.site(jar.site)?.jar === jar.name; }

  for(site: string): Jar {
    const kept = this.store.site(site)?.jar;
    if (kept) return this.#make(kept, site);
    let jar = this.#loose.get(site);
    if (!jar) this.#loose.set(site, jar = this.#make('jar-' + randomBytes(8).toString('hex'), site));
    return jar;
  }
  keep(jar: Jar) {
    this.store.touchSite(jar.site);
    this.store.run('update sites set jar=? where site=?', jar.name, jar.site);
  }
  /** Mark a site as kept before it has been visited (imported passwords). */
  keepSite(site: string) {
    this.store.touchSite(site);
    if (!this.store.site(site)!.jar) this.store.run('update sites set jar=? where site=?', 'jar-' + randomBytes(8).toString('hex'), site);
  }
  async unkeep(site: string) {
    const name = this.store.site(site)?.jar;
    if (!name) return;
    this.store.run('update sites set jar=null where site=?', site);
    this.#loose.delete(site);
    await this.#wipe(this.#make(name, site));
  }
  async #wipe(jar: Jar) {
    await Promise.allSettled([jar.session.clearStorageData(), jar.session.clearCache(), jar.session.clearAuthCache()]);
  }
  /** Throw away what a site stored, unless it is kept. The next visit starts with a new jar. */
  async compost(site: string) {
    const jar = this.#loose.get(site);
    this.#loose.delete(site);
    if (jar && !this.isKept(jar)) await this.#wipe(jar);
  }
  async compostAll() { await Promise.all([...this.#loose.keys()].map(s => this.compost(s))); }

  /** At start, before any session exists: delete the folders of jars nobody kept. */
  sweep() {
    if (!existsSync(this.dir)) return;
    const kept = new Set(this.store.all<{ jar: string }>('select jar from sites where jar is not null').map(r => r.jar));
    for (const name of readdirSync(this.dir))
      if (/^jar-[0-9a-f]{16}$/.test(name) && !kept.has(name)) rmSync(join(this.dir, name), { recursive: true, force: true });
  }
}
