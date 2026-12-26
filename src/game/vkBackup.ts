import { splitVkChunks } from './vkCloudSafety';

// Live keys stay compatible with previous clients. Before the first destructive
// StorageSet, verify an independent copy of the exact preceding generation.
export function vkBackup(prefix: string, previous: string, at: number, day: number, size: number) {
  const parts = splitVkChunks(previous,size);
  const items = parts.map((value,i) => ({key:prefix + i, value}));
  items.push({key:prefix + 'head',value:JSON.stringify({count:parts.length,at,day})});
  return {
    cost: items.length,
    async stage(set: (key:string,value:string) => Promise<unknown>,
      get: (keys:string[]) => Promise<Record<string,string>>) {
      for (const {key,value} of items) await set(key,value);
      const result = await get(items.map(item => item.key));
      if (items.some(({key,value}) => result[key] !== value)) throw Error('Unverified VK backup');
    },
  };
}
