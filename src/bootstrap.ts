import { prepareYandexSdk } from './game/yandexSdk';
// Dynamic import is intentional: translated module constants must see the SDK language.
if (import.meta.env.VITE_PLATFORM === 'yandex') await prepareYandexSdk();
await import('./main');
