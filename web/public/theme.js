// Applies a chosen theme before the first paint; src/shell/page-meta.ts follows later changes.
// A file, as the daemon's Content-Security-Policy refuses inline scripts.
{
  const theme = localStorage.getItem("pastai.theme");
  if (theme === "light" || theme === "dark") {
    document.documentElement.dataset.theme = theme;
    for (const meta of document.querySelectorAll("meta[name=theme-color]")) {
      meta.media = meta.dataset.scheme === theme ? "all" : "not all";
    }
  }
}
