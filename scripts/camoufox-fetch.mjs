import fs from "node:fs";
import path from "node:path";
import { CamoufoxFetcher } from "@camoufox/camoufox";
import { downloadMmdb } from "@camoufox/camoufox/dist/geolocation.js";
import { LAUNCH_FILE, OS_NAME } from "@camoufox/camoufox/dist/paths.js";
import { camoufoxPath, launchPath } from "@camoufox/camoufox/dist/pkgman.js";

const githubToken = process.env.GITHUB_TOKEN?.trim() || "";
const originalFetch = globalThis.fetch;

function getUrl(input) {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input === "object" && "url" in input) {
    return String(input.url);
  }
  return "";
}

function shouldAttachGithubToken(url) {
  return (
    url.startsWith("https://api.github.com/") ||
    url.startsWith("https://github.com/") ||
    url.startsWith("https://objects.githubusercontent.com/")
  );
}

if (githubToken) {
  console.log("Using GITHUB_TOKEN for Camoufox GitHub downloads.");

  globalThis.fetch = async (input, init) => {
    const url = getUrl(input);
    if (!shouldAttachGithubToken(url)) {
      return originalFetch(input, init);
    }

    const headers = new Headers(
      init?.headers ??
        (input && typeof input === "object" && "headers" in input
          ? input.headers
          : undefined),
    );

    if (!headers.has("authorization")) {
      headers.set("authorization", `Bearer ${githubToken}`);
    }

    if (url.startsWith("https://api.github.com/")) {
      headers.set("accept", "application/vnd.github+json");
      headers.set("x-github-api-version", "2022-11-28");
    }

    return originalFetch(input, { ...init, headers });
  };
}

await (await new CamoufoxFetcher().init()).install();

// Camoufox 159.0-beta.46 and later name the Linux executable `camoucat-bin`,
// but @camoufox/camoufox still launches `camoufox-bin`.
if (OS_NAME === "lin") {
  const expected = path.join(camoufoxPath(), LAUNCH_FILE[OS_NAME]);
  const renamed = path.join(camoufoxPath(), "camoucat-bin");
  if (!fs.existsSync(expected) && fs.existsSync(renamed)) {
    fs.symlinkSync(path.basename(renamed), expected);
    console.log(`Linked ${expected} to ${path.basename(renamed)}.`);
  }
}

// Throws if the executable is missing, so a broken image fails to build.
console.log(`Camoufox executable: ${launchPath()}`);

await downloadMmdb();
