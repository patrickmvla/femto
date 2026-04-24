import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import icon from "astro-icon";

// Static output. Zero client-side JS in v1 per [[frontend-metrics-hosted-solo-dev-local]].
// `@astrojs/react` is intentionally NOT included: no React component is used
// anywhere in the site. MDX files use Astro components only. Adding react()
// as an integration caused ~195 KB of React+ReactDOM to ship client-side
// (measured 2026-04-24 on first build) even without any `client:*` directives.
// No Mermaid — diagrams are Figma-exported SVG per
// [[site-v1-figma-svgs-mlperf-labels-inline-disclosure]] D2.
export default defineConfig({
  site: "https://femto.dev",
  output: "static",
  integrations: [mdx(), icon()],
  markdown: {
    syntaxHighlight: "shiki",
    shikiConfig: {
      theme: "github-dark",
    },
  },
});
