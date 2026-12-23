import type { YaSdk } from './platform';

let prepared: Promise<YaSdk | null> | undefined;
let language: string | undefined;

/** SDK starts once before translated modules are evaluated. */
export function prepareYandexSdk(): Promise<YaSdk | null> {
  if (prepared) return prepared;
  const startup = async () => {
    if (!window.YaGames) {
      await new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/sdk.js';
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Yandex SDK unavailable'));
        document.head.append(script);
      });
    }
    return (await window.YaGames?.init()) ?? null;
  };
  let timer: ReturnType<typeof setTimeout>;
  prepared = Promise.race([
    startup(),
    new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 6000); }),
  ]).catch(() => null).then(sdk => {
    clearTimeout(timer);
    language = sdk?.environment?.i18n?.lang;
    return sdk;
  });
  return prepared;
}

export const yandexLanguage = (): string | undefined => language;
