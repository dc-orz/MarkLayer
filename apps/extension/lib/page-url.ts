import { signal } from '@preact/signals';

/** Keep hash-router paths as part of the page. Section links and share fragments stay on the same page. */
export function pageUrl(href: string = location.href): string {
  const hash = href.indexOf('#');
  return hash < 0 || /^#!?\//.test(href.slice(hash)) ? href : href.slice(0, hash);
}

/**
 * The page an annotation is actually about.
 *
 * The extension is injected into that page, so `location.href` is already right
 * and it leaves this null. The web viewer is a wrapper around a *proxied* page,
 * where `location.href` is the share URL — so it sets this to the page it framed,
 * or every comment records where it was read instead of what it was about.
 */
export const annotatedUrl = signal<string | null>(null);
