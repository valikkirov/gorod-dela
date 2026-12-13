import { check } from './common.mjs';

export function taggedLink(link, contentId, campaignId, targetId, source) {
  if (link === undefined) return;
  check(typeof link === 'string' && URL.canParse(link), 'invalid link');
  const url = new URL(link);
  check(['https://www.gorod-dela.ru', 'https://gorod-dela.ru'].includes(url.origin) &&
    url.protocol === 'https:' && !url.username && !url.password, 'unapproved origin');
  url.searchParams.set('utm_source', source);
  url.searchParams.set('utm_medium', 'organic_social');
  url.searchParams.set('utm_campaign', campaignId);
  url.searchParams.set('utm_content', contentId + '-' + targetId);
  return url.href;
}
