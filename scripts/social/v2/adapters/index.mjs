import { telegram } from './telegram.mjs';
import { vkWall } from './vk.mjs';
import { manual } from './manual.mjs';

export const adapters = { telegram, vk: vkWall, manual };
