import { createHash } from "node:crypto";

// Picks one of the 21 logos for the <img> right before it. The header and
// footer share the pick through window.__siteLogo.
export const SITE_LOGO_SCRIPT = `(function (img) {
   window.__siteLogo ??= Math.floor(Math.random() * 21) + 1;
   img.src = "/images/logos/logo-" + window.__siteLogo + ".webp";
})(document.currentScript.previousElementSibling);`;

// Astro's CSP doesn't hash is:inline scripts, so pages allow this one by hand.
export const SITE_LOGO_SCRIPT_HASH = `sha256-${createHash("sha256")
   .update(SITE_LOGO_SCRIPT)
   .digest("base64")}` as const;
