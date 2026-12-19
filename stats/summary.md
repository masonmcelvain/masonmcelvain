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
| EmailSubscription.astro script | 6.39 kB | 18.72 kB |
| embla-carousel.esm.js | 9.55 kB | 43.13 kB |
| ImageCarousel.astro script | 2.48 kB | 7.46 kB |
| KeyboardShortcutsLegend.astro script | 0.71 kB | 2.29 kB |
| page.js | 1.45 kB | 5.09 kB |
| TableOfContents.astro script | 0.62 kB | 1.57 kB |
| touch.js | 0.38 kB | 0.73 kB |
| VideoWithCaption.astro script | 0.58 kB | 1.90 kB |
| **Total** | **22.22 kB** | **80.96 kB** |

## Worker

**236.31 kB** Brotli, 807.65 kB rendered, in 13 chunks.
worker.yml has the sizes per chunk and module.
