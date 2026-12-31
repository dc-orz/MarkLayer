import { pageUrl } from './page-url';

// A matching URL alone cannot identify a pending request after going back to the same page.
let revision = 0;
export const reviewRevision = () => revision;

export function watchReviewRoutes(change: (key: string) => void) {
  let href = location.href;
  let key = pageUrl(href);
  const sync = () => {
    if (href === location.href) return;
    href = location.href;
    const next = pageUrl(href);
    if (next === key) return;
    key = next;
    revision++;
    change(next);
  };
  // Observes the main world's committed History API navigations from the isolated content script.
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  navigation?.addEventListener('currententrychange', sync);
  window.addEventListener('popstate', sync);
  window.addEventListener('hashchange', sync);
  window.addEventListener('pageshow', sync);
  const fallback = navigation ? undefined : window.setInterval(sync, 180);
  return () => {
    navigation?.removeEventListener('currententrychange', sync);
    window.removeEventListener('popstate', sync);
    window.removeEventListener('hashchange', sync);
    window.removeEventListener('pageshow', sync);
    window.clearInterval(fallback);
  };
}
