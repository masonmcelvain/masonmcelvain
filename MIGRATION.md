# Next.js on Vercel → Astro on Cloudflare

This branch ports the site from Next.js 16 on Vercel to Astro 7 on Cloudflare Workers. It's deployed with the `cf` CLI. Delete this file once the cutover is done.

## What changed

- **Static build.** Every page is prerendered to HTML. Only two routes run on the Worker:
   - the newsletter signup action, `src/actions/index.ts`
   - the legacy `/_next/image` redirect, `src/pages/[legacyPrefix]/image.ts`
- **Build-time images.** Local photos (`src/assets/images`) and every R2 post image are resized with Sharp during `astro build`. Nothing optimizes images at runtime, so there's no image cache to meter.
- **Random logo.** It's picked in the browser now (`src/components/SiteLogo.astro`), since pages are static. The header and footer still match.
- **Newsletter emails.** New emails load images through Cloudflare Image Transformations (`/cdn-cgi/image/...`). Emails that were already sent used `/_next/image?url=...`, and those requests now get a 301 to the same transformation. Only `media.masonmcelvain.com/blog/...` sources are accepted.
- **Email preview.** The dev-only `/email-preview/[slug]` route is now `pnpm email:preview <slug>`, which writes `.tmp/email-<slug>.html`.
- **Sentry.** Now uses `@sentry/astro` (client plus Worker). The `/monitoring` tunnel route is gone. The DSN env var is now `PUBLIC_SENTRY_DSN`.
- **Layout.** Everything app-related lives under `src/` (Astro's conventions), and `@/` maps to `src/`.

```
src/
  actions/          Astro Actions (newsletter signup)
  assets/images/    Local photos, optimized at build time
  components/       .astro components and React islands (PascalCase)
    icons/          Social icons
    mdx/            Components available inside post MDX
  content/posts/    Blog posts (MDX)
  content.config.ts Content collection schema
  data/             Static data (projects)
  email/            Newsletter email rendering (Node only, never imported by pages)
  layouts/          BaseLayout
  lib/              Small shared helpers
  pages/            Routes
  styles/           Tailwind entry
bin/                Node scripts (email draft/preview, R2 video upload)
```

## Before the first deploy (Mason)

1. **Resend secrets:** for local dev, copy `.dev.vars.example` to `.dev.vars` and fill in `RESEND_API_KEY` and `RESEND_AUDIENCE_ID` (the same values as in Vercel). The first deploy uploads them to the Worker, and later deploys keep them.
2. **Image Transformations:** in the Cloudflare dashboard, open the `masonmcelvain.com` zone, then Images → Transformations, and enable it. The R2 media host is on the same zone, so no extra origin setup is needed. If you'd rather not enable it, set `USE_TRANSFORMATIONS = false` in `src/pages/[legacyPrefix]/image.ts` and return `mediaUrl(src)` from `emailImageUrl()` in `src/email/components.tsx`.
3. **Temporary pnpm exclusions:** `pnpm-workspace.yaml` has temporary `minimumReleaseAgeExclude` entries, because Astro 7.5, the Cloudflare adapter 15 and `cf` are days old. Remove them after 2026-12-19.

## Deploy and check on workers.dev

The first deploy is manual. It creates the Worker and uploads its secrets:

```sh
pnpm exec cf auth login
pnpm build
pnpm exec cf deploy --prebuilt --secrets-file .dev.vars
```

Check the `*.workers.dev` URL:

- [ ] `/`, `/blog`, every `/blog/<slug>`, `/share/netsuite-pipeline` return 200. `/blog/` redirects to `/blog`. A bogus path shows the 404 page.
- [ ] Images load from `/_astro/...webp` with `srcset`.
- [ ] The logo changes on reload, and the header and footer match.
- [ ] Carousel, videos, TOC, and the j/k/g/G shortcuts work.
- [ ] Newsletter signup with a test address shows up in Resend. Delete it afterwards.
- [ ] Old email image URL: `/_next/image?url=https%3A%2F%2Fmedia.masonmcelvain.com%2Fblog%2Fsummer-26%2Fbryce.jpeg&w=1200&q=75` returns a 301. The transformation target only works on the real domain.

## Connect Workers Builds

Workers Builds deploys `main` and builds a Preview for each branch, like usehop. Set it up before merging this branch. In the dashboard, open the `masonmcelvain` Worker, then Settings → Builds, and connect the GitHub repo:

- **Branch:** `main`
- **Build command:** empty
- **Deploy command:** `pnpm run deploy`
- **Build cache:** enabled. It keeps `node_modules/.astro`, so builds don't download and resize every R2 image again.
- **Build variables and secrets:** `SENTRY_AUTH_TOKEN` as a secret, for source map uploads
- **Preview builds:** enabled, with preview command `pnpm exec cf previews deploy`

Previews don't inherit production secrets, so newsletter signup fails on a Preview URL unless you add `RESEND_*` in the Worker's Preview settings. Leaving them out keeps test signups out of the real audience.

Check that the first `main` build still lists both secrets with `pnpm exec cf workers secrets list masonmcelvain`. The first PR build will show whether `cf previews deploy` runs `astro build` on its own.

After the merge, delete the GitHub secrets the old deploy workflow used: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `RESEND_API_KEY`, `RESEND_AUDIENCE_ID` and `SENTRY_AUTH_TOKEN`.

## Cutover (production)

The zone's DNS still points at Vercel: the apex is a DNS-only `A` record to `216.198.79.1`, and `www` is a DNS-only CNAME to Vercel, which also does the www → apex redirect. We moved usehop.app the same way, and these steps follow what worked there.

1. **Move the www redirect to Cloudflare.** Add the redirect rule first. It does nothing until `www` is proxied, so this order never leaves www broken. `entrypoint replace` replaces every rule in the phase. The zone has none today, so check with `entrypoint get` first.

   ```sh
   pnpm exec cf rulesets entrypoint get http_request_dynamic_redirect --zone masonmcelvain.com
   pnpm exec cf rulesets entrypoint replace http_request_dynamic_redirect --zone masonmcelvain.com --body '{"rules":[{"description":"Redirect www to apex","expression":"(http.host eq \"www.masonmcelvain.com\")","action":"redirect","action_parameters":{"from_value":{"status_code":301,"target_url":{"expression":"concat(\"https://masonmcelvain.com\", http.request.uri.path)"},"preserve_query_string":true}},"enabled":true}]}'
   ```

   Then replace the www CNAME with a proxied placeholder so Cloudflare sees the traffic:

   ```sh
   pnpm exec cf dns records list --zone masonmcelvain.com   # find the www CNAME's id
   pnpm exec cf dns records update <www-record-id> --zone masonmcelvain.com --body '{"type":"AAAA","name":"www.masonmcelvain.com","content":"100::","proxied":true,"ttl":1}'
   ```

   `curl -I 'https://www.masonmcelvain.com/blog?x=1'` should return a 301 to `https://masonmcelvain.com/blog?x=1` with `server: cloudflare`.

2. **Attach the apex.** Deploying with `domains` set fails with code 100117 ("already has externally managed DNS records") while the Vercel `A` record exists. The Worker still uploads, but the domain isn't attached. So uncomment `domains: ["masonmcelvain.com"]` in `cloudflare.config.ts` and get that commit onto `main`, so later builds keep it. Its build fails to attach the domain for this reason. Then delete the record and deploy right away. The apex is down between the two.

   ```sh
   pnpm exec cf dns records delete <apex-a-record-id> --zone masonmcelvain.com --force
   pnpm run deploy   # or retry the latest main build in the dashboard
   ```

   `cf dns records delete` needs `--force` when it isn't run in an interactive terminal.

3. **Check through Cloudflare's resolver.** If anything looked up the apex while it had no record, your machine may cache that answer for up to 30 minutes (the zone's SOA minimum is 1800s). That isn't a failed cutover:

   ```sh
   curl -I --resolve masonmcelvain.com:443:$(dig +short masonmcelvain.com @1.1.1.1 | head -1) https://masonmcelvain.com
   ```

4. Re-run the checklist on `https://masonmcelvain.com`, including the old email image URL and a `/cdn-cgi/image/...` URL.
5. Remove the domains from the Vercel project. Keep that project for about a week as a rollback, then delete it. Removing it also stops the failing Vercel check on PRs, and leaves the repo's `Production` and `Preview` GitHub environments behind to delete.
6. Set `workersDev: false` in `cloudflare.config.ts`, so the site isn't also served at `masonmcelvain.<subdomain>.workers.dev`. Preview URLs stay on because `previewUrls` is set explicitly.

Leave the email records (MX, SPF, DMARC, Resend DKIM, `send.`) and the `media` R2 record alone.

**Rollback:** comment out `domains` and deploy, which removes the Worker's custom domain. Then re-create `A masonmcelvain.com → 216.198.79.1` and `CNAME www.masonmcelvain.com → 04fee4015cd44d89.vercel-dns-017.com`, both DNS-only, and re-add the domains in Vercel if you already removed them.
