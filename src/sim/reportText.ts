import { historicalText, L, tr, verbatim } from './i18n';
import { newsLine } from './regulars';
import { isFemale, reportFirstName } from './residents';

// Only interpret complete, known statements from the game's resident history.
// In particular, never run a player's venue name through the resident name table.
export function reportNews(text: string): string {
  const match = /^(\S+) (.+)$/.exec(text.replace(/\u00a0/g, ' '));
  if (!match) return text;
  const [, name, action] = match;
  const first = reportFirstName(name);
  if (!first) return text;
  switch (action) {
    case 'теперь в постоянных гостях': case 'is now a regular':
      return newsLine(first, 'visiting', 'regular')!;
    case 'впервые зашёл': case 'впервые зашла': case 'came in for the first time':
      return newsLine(first, 'new', 'visiting')!;
    case 'стал заходить реже': case 'стала заходить реже': case 'started coming in less often':
      return newsLine(first, 'regular', 'visiting')!;
    case 'вернулся': case 'вернулась': case 'came back':
      return newsLine(first, 'lost', 'visiting')!;
    default: return historicalText(text);
  }
}

export function neighbourMessage(name: string, good: boolean, n: number): string {
  const f = isFemale(name);
  const first = verbatim(reportFirstName(name) ?? name);
  if (good) return n > 0
    ? tr`💬 ${first} ${f ? L('рассказала') : L('рассказал')} соседям, как вы извинились за\u00a0вчерашнее: о\u00a0вас узнали ещё ${n}\u00a0чел.`
    : tr`💬 ${first} ${f ? L('рассказала') : L('рассказал')} соседям, как вы извинились за\u00a0вчерашнее`;
  return n > 0
    ? tr`💬 ${first} ${f ? L('написала') : L('написал')} в\u00a0чат дома, как ${f ? L('её') : L('его')} не\u00a0выслушали. ${n}\u00a0чел. из\u00a0ваших гостей стали относиться к\u00a0вам холоднее`
    : tr`💬 ${first} ${f ? L('написала') : L('написал')} в\u00a0чат дома, как ${f ? L('её') : L('его')} не\u00a0выслушали. Обошлось: ваших гостей там почти нет`;
}

export function reportEvent(text: string): string {
  if (!text.startsWith('💬 ')) return historicalText(text);
  const line = text.replace(/\u00a0/g, ' ');
  const bad = /^💬 (\S+) (?:написала? в чат дома, как (?:её|его) не выслушали\. (?:([0-9]+) чел\. из ваших гостей стали относиться к вам холоднее|Обошлось: ваших гостей там почти нет)|posted in the building chat about how (?:she|he) wasn't heard out\. (?:([0-9]+) of your guests cooled toward you|No harm done: hardly any of your guests are there))$/.exec(line);
  const match = bad ?? /^💬 (\S+) (?:рассказала? соседям, как вы извинились за вчерашнее(?:: о вас узнали ещё ([0-9]+) чел\.)?|told the neighbours how you apologized(?:: ([0-9]+) more people heard about you)?)$/.exec(line);
  if (!match || !reportFirstName(match[1])) return text;
  const count = Number(match[2] ?? match[3] ?? 0);
  return Number.isSafeInteger(count) ? neighbourMessage(match[1], !bad, count) : text;
}
