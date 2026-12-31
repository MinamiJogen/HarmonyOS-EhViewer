import { CATEGORY_ALL, CATEGORY_NON_H } from '../constants/AppConstants';

// Imported .ehviewer records can carry the Android category bit as a decimal string.
// Never infer a gallery's category from its title, tags or the referring gallery.
export function isNonHCategory(categoryLabel: string): boolean {
  if (typeof categoryLabel !== 'string') return false;
  const category = categoryLabel.trim().toLowerCase();
  return category === 'non-h' || category === CATEGORY_NON_H.toString();
}

// Only search-style lists support f_cats. Favorites, rankings and image search
// still need the same local check, as do responses that ignore this parameter.
export function showcaseListUrl(url: string, showcaseMode: boolean): string {
  if (!showcaseMode || !/^https?:\/\/(?:e-hentai|exhentai)\.org\/(?:watched\/?|(?:tag|uploader)\/[^?#]+)?(?:[?#]|$)/i.test(url)) {
    return url;
  }
  const hashAt = url.indexOf('#');
  const hash = hashAt < 0 ? '' : url.substring(hashAt);
  const target = hashAt < 0 ? url : url.substring(0, hashAt);
  const queryAt = target.indexOf('?');
  const path = queryAt < 0 ? target : target.substring(0, queryAt);
  const params = queryAt < 0 ? [] : target.substring(queryAt + 1).split('&')
    .filter((param: string): boolean => !!param && !/^f_cats(?:=|$)/i.test(param));
  params.push('f_cats=' + ((~CATEGORY_NON_H) & CATEGORY_ALL).toString());
  return path + '?' + params.join('&') + hash;
}

// Keep account and sign-in pages available without exposing an unfiltered gallery WebView.
export function showcaseWebPageAllowed(url: string): boolean {
  return /^https:\/\/(?:e-hentai|exhentai)\.org\/(?:uconfig|news)\.php(?:[?#]|$)/i.test(url) ||
    /^https:\/\/forums\.e-hentai\.org\/(?:index\.php)?(?:\?act=Login(?:&[^#]*)?)?(?:#|$)/i.test(url);
}
