import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const boards = ["jc4827w543c", "jc4827w543r"];

export async function buildCatalog(releases, output, download) {
  const entries = [];
  const eligible = releases.filter((release) =>
    !release.draft && !release.prerelease && /^firmware-\d+\.\d+$/.test(release.tag_name)
  ).sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));

  for (const release of eligible) {
    const names = new Set(release.assets.map((asset) => asset.name));
    for (const board of boards) {
      const factory = `roaster-firmware-${board}-factory.bin`;
      const checksum = board === "jc4827w543c" ? "factory-sha256.txt" : `factory-${board}-sha256.txt`;
      if (!names.has(factory) && !names.has(checksum)) continue;
      if (!names.has(factory) || !names.has(checksum)) {
        throw new Error(`Incomplete ${board} factory assets for ${release.tag_name}`);
      }
      const revision = release.body?.match(/built from commit ([0-9a-f]{40})/i)?.[1];
      if (!revision || !Number.isFinite(Date.parse(release.published_at))) {
        throw new Error(`Missing revision or publication date for ${release.tag_name}`);
      }
      const directory = join(output, "firmware", release.tag_name, board);
      await mkdir(directory, { recursive: true });
      await download(release.tag_name, directory, [factory, checksum]);
      const image = await readFile(join(directory, factory));
      const sha = (await readFile(join(directory, checksum), "utf8")).trim();
      const match = sha.match(/^([a-f0-9]{64})  (\S+)$/);
      if (image.length !== 0x400000 || !match || match[2] !== factory ||
          createHash("sha256").update(image).digest("hex") !== match[1]) {
        throw new Error(`Invalid ${board} factory image or checksum for ${release.tag_name}`);
      }
      await writeFile(join(directory, "manifest.json"), JSON.stringify({
        name: `Coffee Roaster ${board.toUpperCase()}`,
        version: release.tag_name,
        new_install_improv_wait_time: 0,
        builds: [{ chipFamily: "ESP32-S3", parts: [{ path: factory, offset: 0 }] }],
      }, null, 2) + "\n");
      entries.push({
        board,
        version: release.tag_name,
        revision,
        published: release.published_at,
        releaseUrl: release.html_url,
        manifest: `./firmware/${release.tag_name}/${board}/manifest.json`,
        sha256: match[1],
      });
    }
  }
  await writeFile(join(output, "firmware-catalog.json"), JSON.stringify(entries, null, 2) + "\n");
  return entries;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repo = process.env.GITHUB_REPOSITORY;
  const output = resolve(process.argv[2] || "_site");
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Invalid GITHUB_REPOSITORY");
  const pages = JSON.parse(execFileSync("gh", [
    "api", "--paginate", "--slurp", `repos/${repo}/releases?per_page=100`,
  ], { encoding: "utf8" }));
  await mkdir(output, { recursive: true });
  const entries = await buildCatalog(pages.flat(), output, async (tag, directory, files) => {
    execFileSync("gh", [
      "release", "download", tag, "--repo", repo, "--dir", directory,
      ...files.flatMap((file) => ["--pattern", file]),
    ], { stdio: "inherit" });
  });
  console.log(`Published ${entries.length} compatible firmware versions`);
}
