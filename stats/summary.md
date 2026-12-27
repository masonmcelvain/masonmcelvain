# Bundle summary

Written by `pnpm stats` from client.yml and worker.yml, which list every
module. Rendered is each module's code after tree-shaking, before
minification; Brotli is that code compressed on its own. Both are summed
per chunk, so they don't match the files on disk exactly, but they move
with them.

## Client JS

What browsers download.

| Chunk | Brotli | Rendered |
| --- | ---: | ---: |
| client.js | 0.06 kB | 0.07 kB |
| EmailSubscription.astro script | 6.40 kB | 18.72 kB |
| ImageCarousel.astro script | 0.99 kB | 2.87 kB |
| KeyboardShortcutsLegend.astro script | 0.71 kB | 2.29 kB |
| near-viewport.js | 0.29 kB | 0.63 kB |
| page.js | 1.46 kB | 5.10 kB |
| TableOfContents.astro script | 0.62 kB | 1.57 kB |
| VideoWithCaption.astro script | 0.67 kB | 2.00 kB |
| **Total** | **11.21 kB** | **33.25 kB** |

## Worker

**236.82 kB** Brotli, 811.19 kB rendered, in 13 chunks.
worker.yml has the sizes per chunk and module.
