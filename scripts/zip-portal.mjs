// Архив для площадки (node scripts/zip-portal.mjs yandex|vk|crazygames): index.html в корне,
// имена файлов латиницей без пробелов (Яндекс, 1.22), не больше 1 500 файлов (CrazyGames)
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const name = process.argv[2] ?? 'yandex';
const dir = `dist-${name}`;
const zip = `gorod-dela-${name}.zip`;
let total = 0;
let files = 0;
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (!/^[A-Za-z0-9._-]+$/.test(f)) throw new Error(`Имя файла не подходит для Яндекс Игр: ${p}`);
    if (statSync(p).isDirectory()) walk(p);
    else {
      total += statSync(p).size;
      files += 1;
    }
  }
};
walk(dir);
if (total > 100 * 1024 * 1024) throw new Error(`Больше 100 МБ: ${total}`);
if (files > 1500) throw new Error(`Больше 1 500 файлов: ${files}`);
rmSync(zip, { force: true });
// На Windows системной команды zip обычно нет: Compress-Archive собирает тот же
// архив с index.html в корне. На CI Linux оставляем проверенную zip-команду.
if (process.platform === 'win32' && name === 'yandex') {
  // Compress-Archive can produce backslash-separated ZIP entries on Windows.
  // Yandex's HTML asset references use forward slashes; write exact portable names.
  const command = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.IO.Compression',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$root = (Get-Location).Path',
    '$output = Join-Path (Split-Path -Parent $root) "gorod-dela-yandex.zip"',
    '$archive = [IO.Compression.ZipFile]::Open($output, [IO.Compression.ZipArchiveMode]::Create)',
    'try { Get-ChildItem -LiteralPath $root -File -Recurse -Force | ForEach-Object {',
    '  $entry = $_.FullName.Substring($root.Length + 1).Replace([char]92, [char]47)',
    '  [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $_.FullName, $entry, [IO.Compression.CompressionLevel]::Optimal) | Out-Null',
    '} } finally { $archive.Dispose() }',
  ].join('\n');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { cwd: dir });
} else if (process.platform === 'win32') {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Compress-Archive -Path * -DestinationPath "../${zip}" -Force`], { cwd: dir });
} else {
  execFileSync('zip', ['-qr', `../${zip}`, '.'], { cwd: dir });
}
console.log(`${zip}: ${files} файлов, ${(total / 1024 / 1024).toFixed(1)} МБ`);
