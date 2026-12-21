// Set QA before Vite loads the VK mode environment, also on Windows.
process.env.VITE_VK_QA = '1';
const { build } = await import('vite');
await build({ mode: 'vk', build: { outDir: '.qa/vk' } });
