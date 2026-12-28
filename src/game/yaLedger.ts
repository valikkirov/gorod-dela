// One IDB record is the commit point. The old storage keys are compatibility mirrors.
export type CityRecord = {
  raw: string | null;
  revision: string | null;
  date: string | null;
};
export type Head = CityRecord & {
  reset?: { target: number; backup: CityRecord; cloud: string };
  previous?: CityRecord;
  clearedAt?: number;
};

export function tuple({raw, revision, date}: CityRecord): CityRecord {
  return {raw, revision, date};
}

export function validHead(value: Head) {
  const valid = (x: CityRecord) => x && [x.raw,x.revision,x.date].every(v => v === null || typeof v === 'string');
  return valid(value) && (value.clearedAt === undefined || Number.isSafeInteger(value.clearedAt)) && (!value.reset || (valid(value.reset.backup) &&
    Number.isSafeInteger(value.reset.target) && typeof value.reset.cloud === 'string'));
}

export class YaLedger {
  private constructor(private db: IDBDatabase, private key: string) {}

  static open(key: string, database = 'gorod-dela-yandex'): Promise<YaLedger> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(database, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('cities');
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(Error('Blocked database upgrade'));
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(new YaLedger(db,key));
      };
    });
  }

  read(): Promise<Head | undefined> {
    return new Promise((resolve,reject) => {
      const tx = this.db.transaction('cities','readonly');
      const request = tx.objectStore('cities').get(this.key);
      tx.onabort = () => reject(tx.error ?? Error('Read aborted'));
      tx.oncomplete = () => resolve(request.result);
    });
  }

  // Compare and install in the same transaction, even if another document's
  // localStorage cache has not caught up yet. Never await SDK calls inside IDB.
  transact(update: (current?: Head) => Head): Promise<Head> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('cities','readwrite',{durability:'strict'});
      const store = tx.objectStore('cities');
      const request = store.get(this.key);
      let result: Head, reason: unknown;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(reason ?? tx.error ?? Error('Commit aborted'));
      request.onsuccess = () => {
        try {
          const current: Head | undefined = request.result;
          if (current !== undefined && !validHead(current)) throw Error('Invalid checkpoint');
          result = update(current);
          if (result !== current) store.put(result,this.key);
        } catch (error) { reason = error; tx.abort(); }
      };
    });
  }
}
