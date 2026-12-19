import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// Builds the site with bundle reports on (see bundleReport in
// astro.config.mjs) and writes them to stats/ for committing, so size changes
// show up in diffs. CI runs this on every branch push and commits the result.
//
// Reports are normalized so diffs show only real changes, and the script
// fails instead of committing noise when the assumptions behind that stop
// holding (a new hash length, a new kind of path, a moved report).

const RAW_DIR = path.join(process.cwd(), ".tmp", "stats");
const OUT_DIR = path.join(process.cwd(), "stats");

// Vite environment → committed file name.
const REPORTS = { client: "client.yml", ssr: "worker.yml" } as const;

// pnpm's store folder names include peer dependency versions, so a bump of,
// say, @types/node renames the path of every Astro module.
const PNPM_STORE = /node_modules\/\.pnpm\/[^/]+\/node_modules\//g;

// Chunk names end in an 8-character content hash, after "." (client) or "_"
// (Worker). Removing it keeps a one-line change from renaming the chunk.
const HASHED_CHUNK = /^(.+)[._][A-Za-z0-9_-]{8}(\.m?js):$/;

// Chunks without a hash. Adding one here is a deliberate choice, so a new
// unhashed file, or a hash that isn't 8 characters, fails the run.
const UNHASHED_CHUNKS = new Set([
   "entry.mjs:",
   "virtual_astro_middleware.mjs:",
]);

// The only variables the build gets. Astro inlines any variable whose name
// appears in a module's source wherever it can't replace import.meta.env
// statically (Astro's actions runtime reads `import.meta.env?.PROD`). With the
// full environment, `_` and CI's `CI` end up in the Worker, and the stats
// differ from machine to machine.
const BUILD_ENV_KEYS = [
   "PATH",
   "HOME",
   "TMPDIR",
   "HTTP_PROXY",
   "HTTPS_PROXY",
   "NO_PROXY",
   "http_proxy",
   "https_proxy",
   "no_proxy",
   "NODE_EXTRA_CA_CERTS",
];

class StatsError extends Error {}

function normalize(report: string, file: string): string {
   const fail = (lineNo: number, problem: string, line: string) => {
      throw new StatsError(`${file}:${lineNo}: ${problem}\n  ${line}`);
   };

   if (report.trim() === "") {
      throw new StatsError(`${file}: report is empty`);
   }
   const lines = report.trimEnd().split("\n");

   const chunks = new Set<string>();
   return (
      lines
         .map((raw, i) => {
            const lineNo = i + 1;
            if (raw.includes(process.cwd())) {
               fail(lineNo, "absolute path left in report", raw);
            }

            let line = raw.replace(PNPM_STORE, "node_modules/");
            if (line.includes(".pnpm")) {
               fail(lineNo, "pnpm store path not normalized", raw);
            }

            // Chunk lines are the only ones that aren't indented.
            if (!line.startsWith(" ")) {
               const match = HASHED_CHUNK.exec(line);
               if (match) {
                  line = `${match[1]}${match[2]}:`;
               } else if (!UNHASHED_CHUNKS.has(line)) {
                  fail(
                     lineNo,
                     "chunk has no 8-character hash and isn't in UNHASHED_CHUNKS",
                     raw,
                  );
               }
               if (chunks.has(line)) {
                  fail(lineNo, `two chunks normalize to ${line}`, raw);
               }
               chunks.add(line);
            }
            return line;
         })
         .join("\n") + "\n"
   );
}

async function main() {
   // A failed report must not leave an old one behind to be read.
   await rm(RAW_DIR, { recursive: true, force: true });
   const env: NodeJS.ProcessEnv = { ANALYZE: "1" };
   for (const key of BUILD_ENV_KEYS) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
   }
   execFileSync("pnpm", ["exec", "astro", "build"], { stdio: "inherit", env });

   await mkdir(OUT_DIR, { recursive: true });
   for (const [environment, file] of Object.entries(REPORTS)) {
      const rawFile = path.join(RAW_DIR, `${environment}.yml`);
      const report = await readFile(rawFile, "utf8").catch(() => {
         throw new StatsError(
            `No ${environment} report at ${rawFile}. Did the build skip the visualizer?`,
         );
      });
      await writeFile(
         path.join(OUT_DIR, file),
         normalize(report, `${environment}.yml`),
      );
      console.log(`Wrote stats/${file}`);
   }
}

main().catch((err: unknown) => {
   if (err instanceof StatsError) {
      console.error(`Bundle stats: ${err.message}`);
      process.exit(1);
   }
   throw err;
});
