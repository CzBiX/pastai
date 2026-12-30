const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

export interface StaticPage {
  html: string;
  /** Whether it refers to something that is not loaded. */
  limited: boolean;
}

/**
 * An HTML file for the `srcdoc` of a sandboxed frame: nothing runs, nothing is loaded from elsewhere,
 * and links open outside of the frame, which may not go anywhere itself.
 */
export function staticPage(source: string): StaticPage {
  const page = new DOMParser().parseFromString(source, "text/html");
  const limited = page.querySelector("script, link[rel~='stylesheet' i], [src]:not([src^='data:' i])") !== null;
  for (const link of page.querySelectorAll("a[href], area[href]")) {
    const href = link.getAttribute("href")!.trim();
    if (href.startsWith("#")) {
      // Alone it would mean the page around the frame, whose address is the base of this one.
      link.setAttribute("href", `about:srcdoc${href}`);
      link.removeAttribute("target");
    } else if (/^https?:/i.test(href)) {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    } else link.removeAttribute("href");
  }
  const policy = page.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = POLICY;
  page.head.prepend(policy);
  return { html: `<!doctype html>${page.documentElement.outerHTML}`, limited };
}
