import type { Theme } from "../features/map/palette";

const STORAGE_KEY = "swiss-atlas-theme";

/** Reading storage throws when the visitor blocks site data. The theme is then not remembered. */
function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function initialTheme(): Theme {
  const stored = readStored();
  if (stored === "light" || stored === "dark") return stored;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function storeTheme(theme: Theme): void {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Same case as above: nothing to remember.
  }
}
