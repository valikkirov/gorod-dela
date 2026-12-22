import { City } from '../sim/city';

type Source = 'local' | 'cloud';
type Issue = { source: Source; raw: string | null };
const issues = new Map<string, Issue[]>();
const localRecovery = new Set<string>();
const checked = new Map<string, string | null>();

export function restoreSnapshot(raw: string): City | null {
  try { return City.restore(JSON.parse(raw)); } catch { return null; }
}

/** Sticky for this page session. Never infer an empty slot from a failed parse. */
export function markIntegrityIssue(key: string, source: Source, raw: string | null): void {
  const list = issues.get(key) ?? [];
  const known = list.some(i => i.source === source && i.raw === raw);
  if (known && !localRecovery.has(key)) return;
  if (!known) list.push({ source, raw });
  issues.set(key, list);
  localRecovery.delete(key);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('gorod-dela:integrity'));
}

export function integrityIssues(key: string): readonly Issue[] {
  return issues.get(key) ?? [];
}
export function cloudIntegrityBlocked(key: string): boolean {
  return integrityIssues(key).length > 0;
}
export function localIntegrityBlocked(key: string): boolean {
  return cloudIntegrityBlocked(key) && !localRecovery.has(key);
}

/** Read even when a preferred cloud copy exists. An unreadable original is not absent. */
export function readLocalSnapshot(key: string): { raw: string | null; city: City | null } {
  try {
    const raw = localStorage.getItem(key);
    const city = raw === null ? null : restoreSnapshot(raw);
    checked.set(key, raw);
    if (raw !== null && !city) markIntegrityIssue(key, 'local', raw);
    return { raw, city };
  } catch {
    markIntegrityIssue(key, 'local', null);
    return { raw: null, city: null };
  }
}

/** Unique verified backups; never overwrite an earlier backup. All must succeed before replacement. */
export function backupOriginals(key: string, current: string | null): boolean {
  try {
    const originals = [...integrityIssues(key), { source: 'local', raw: current }];
    const prefix = key + ':integrity-backup:' + crypto.randomUUID();
    let n = 0;
    for (const i of originals) {
      if (i.raw === null) continue;
      const dest = prefix + ':' + i.source + ':' + n++;
      if (localStorage.getItem(dest) !== null) return false;
      localStorage.setItem(dest, i.raw);
      if (localStorage.getItem(dest) !== i.raw) return false;
    }
    return localStorage.getItem(key) === current;
  } catch { return false; }
}

/** Explicit local recovery only; cloud remains write-blocked until a fresh verified load. */
export function allowLocalRecovery(key: string): void {
  localRecovery.add(key);
}

export function rememberLocalValue(key: string, raw: string | null): void {
  checked.set(key, raw);
}

/** Also protects manual saves, debug starts and a newly damaged key in an open tab. */
export function guardLocalWrite(key: string): boolean {
  if (localIntegrityBlocked(key)) return false;
  try {
    const raw = localStorage.getItem(key);
    if (!checked.has(key) || checked.get(key) !== raw) readLocalSnapshot(key);
  } catch { markIntegrityIssue(key, 'local', null); }
  return !localIntegrityBlocked(key);
}
