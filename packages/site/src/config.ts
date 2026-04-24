// Single source of truth for repo / nav / install-command strings.
// Per contract C9: one config value per concern, no scattered string literals.

export const SITE_REPO_URL = "https://github.com/patrickmvla/femto";
export const SITE_NAME = "femto";
export const SITE_DESCRIPTION =
  "Socratic pre-emission gating layer for AI coding agents.";

// Marketplace identifier must match `.claude-plugin/marketplace.json` → `.name`.
export const MARKETPLACE_ID = "femto-marketplace";
export const INSTALL_COMMAND_MARKETPLACE =
  "/plugin marketplace add patrickmvla/femto";
export const INSTALL_COMMAND_INSTALL = `/plugin install femto@${MARKETPLACE_ID}`;
export const INSTALL_COMMANDS: readonly string[] = [
  INSTALL_COMMAND_MARKETPLACE,
  INSTALL_COMMAND_INSTALL,
];

export interface NavItem {
  href: string;
  label: string;
  external?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "femto" },
  { href: "/quickstart", label: "Quickstart" },
  { href: "/concepts", label: "Concepts" },
  { href: "/packs", label: "Packs" },
  { href: "/metrics", label: "Metrics" },
  { href: "/contributing", label: "Contributing" },
  { href: SITE_REPO_URL, label: "GitHub", external: true },
];

export function repoPath(pathname: string): string {
  const trimmed = pathname.replace(/^\/+/, "");
  return `${SITE_REPO_URL}/tree/main/${trimmed}`;
}

export function repoBlob(pathname: string): string {
  const trimmed = pathname.replace(/^\/+/, "");
  return `${SITE_REPO_URL}/blob/main/${trimmed}`;
}
