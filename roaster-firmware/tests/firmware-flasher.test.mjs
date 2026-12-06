import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildCatalog } from "../../.github/scripts/firmware-catalog.mjs";
import { prepareFactory } from "../tools/prepare-factory.mjs";

const factory = "roaster-firmware-jc4827w543c-factory.bin";
const partitionTable = Buffer.alloc(3072, 0xff);
for (const [index, [name, type, subtype, offset, size]] of [
  ["nvs", 1, 2, 0x9000, 0x5000],
  ["otadata", 1, 0, 0xe000, 0x2000],
  ["app0", 0, 0x10, 0x10000, 0x1f0000],
  ["app1", 0, 0x11, 0x200000, 0x1f0000],
  ["coredump", 1, 3, 0x3f0000, 0x10000],
].entries()) {
  const entry = partitionTable.subarray(index * 32, (index + 1) * 32);
  entry.fill(0);
  entry.writeUInt16LE(0x50aa, 0);
  entry[2] = type;
  entry[3] = subtype;
  entry.writeUInt32LE(offset, 4);
  entry.writeUInt32LE(size, 8);
  entry.write(name, 12, 16, "ascii");
}
const components = [
  [0, "roaster-firmware.ino.bootloader.bin", Buffer.from("bootloader")],
  [0x8000, "roaster-firmware.ino.partitions.bin", partitionTable],
  [0xe000, "boot_app0.bin", Buffer.from("boot-app")],
  [0x10000, "roaster-firmware.ino.bin", Buffer.from("application")],
];

async function fixture(t, board = "jc4827w543c") {
  const dir = await mkdtemp(join(tmpdir(), "roaster-flasher-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const build = join(dir, "build");
  const arduino = join(build, ".arduino");
  await mkdir(arduino, { recursive: true });
  const image = Buffer.alloc(0x400000, 0xff);
  for (const [offset, name, data] of components) {
    data.copy(image, offset);
    await writeFile(join(arduino, name), data);
  }
  await writeFile(join(arduino, "roaster-firmware.ino.merged.bin"), image);
  await writeFile(join(build, "roaster-firmware.bin"), components[3][2]);
  await writeFile(join(arduino, "build.options.json"), JSON.stringify({
    fqbn: "esp32:esp32:esp32s3:FlashMode=dio,FlashSize=4M,PartitionScheme=no_fs",
    customBuildProperties: `-DROASTER_TARGET_BOARD=ROASTER_BOARD_${board.toUpperCase()}`,
  }));
  await writeFile(join(arduino, "flash_args"), [
    "--flash-mode dio --flash-freq 80m --flash-size 4MB",
    ...components.map(([offset, name]) => `0x${offset.toString(16)} ${name}`),
  ].join("\n"));
  await writeFile(join(arduino, "partitions.csv"), [
    "nvs,data,nvs,0x9000,0x5000,",
    "otadata,data,ota,0xe000,0x2000,",
    "app0,app,ota_0,0x10000,0x1F0000,",
    "app1,app,ota_1,0x200000,0x1F0000,",
  ].join("\n"));
  return { dir, build, arduino, image };
}

test("factory image validates layout, components and matching OTA binary", async (t) => {
  const { build, arduino, image } = await fixture(t);
  await prepareFactory(build);
  assert.deepEqual(await readFile(join(build, factory)), image);
  await writeFile(join(build, "roaster-firmware.bin"), "different application");
  await assert.rejects(prepareFactory(build), /OTA applications do not match/);
  await writeFile(join(build, "roaster-firmware.bin"), components[3][2]);
  image[0x9000] = 0;
  await writeFile(join(arduino, "roaster-firmware.ino.merged.bin"), image);
  await assert.rejects(prepareFactory(build), /Unexpected data/);
});

test("factory image rejects incorrect flash layout", async (t) => {
  const { build, arduino } = await fixture(t);
  const invalidTable = Buffer.from(partitionTable);
  invalidTable.writeUInt32LE(0x11000, 2 * 32 + 4);
  await writeFile(join(arduino, "roaster-firmware.ino.partitions.bin"), invalidTable);
  await assert.rejects(prepareFactory(build), /binary partition entry: app0/);
  await writeFile(join(arduino, "flash_args"), "0x1000 wrong.bin\n");
  await assert.rejects(prepareFactory(build), /flash arguments/);
});

test("factory packaging rejects a different board target", async (t) => {
  const { build, image } = await fixture(t, "jc4827w543r");
  await assert.rejects(prepareFactory(build), /JC4827W543C factory target/);
  await prepareFactory(build, "jc4827w543r");
  assert.deepEqual(await readFile(join(build, "roaster-firmware-jc4827w543r-factory.bin")), image);
});

test("catalog keeps board versions separate and rejects missing or corrupt images", async (t) => {
  const { dir, image } = await fixture(t);
  const sha = createHash("sha256").update(image).digest("hex");
  const release = (tag, date, assets) => ({
    tag_name: tag, published_at: date, draft: false, prerelease: false,
    body: `JC4827W543C OTA application built from commit ${"a".repeat(40)}.`,
    html_url: `https://github.com/example/example/releases/tag/${tag}`,
    assets: assets.map((name) => ({ name })),
  });
  const assets = [factory, "factory-sha256.txt"];
  const rFactory = "roaster-firmware-jc4827w543r-factory.bin";
  const rAssets = [rFactory, "factory-jc4827w543r-sha256.txt"];
  const download = async (_tag, directory, [imageName, checksumName]) => {
    await writeFile(join(directory, imageName), image);
    await writeFile(join(directory, checksumName), `${sha}  ${imageName}\n`);
  };
  const output = join(dir, "site");
  await mkdir(output);
  const entries = await buildCatalog([
    release("firmware-1.1", "2026-01-01T00:00:00Z", assets),
    release("firmware-2.1", "2026-02-01T00:00:00Z", [...assets, ...rAssets]),
    release("firmware-3.1", "2026-03-01T00:00:00Z", ["roaster-firmware.bin"]),
  ], output, download);
  assert.deepEqual(entries.map((entry) => [entry.board, entry.version]), [
    ["jc4827w543c", "firmware-2.1"],
    ["jc4827w543r", "firmware-2.1"],
    ["jc4827w543c", "firmware-1.1"],
  ]);
  const manifest = JSON.parse(await readFile(join(output, "firmware/firmware-2.1/jc4827w543r/manifest.json")));
  assert.deepEqual(manifest.builds[0], {
    chipFamily: "ESP32-S3", parts: [{ path: rFactory, offset: 0 }],
  });
  assert.equal(manifest.name, "Coffee Roaster JC4827W543R");
  await assert.rejects(buildCatalog([release("firmware-4.1", "2026-04-01", [factory])], output, download), /Incomplete/);
  await assert.rejects(buildCatalog([release("firmware-4.1", "2026-04-01", [rFactory])], output, download), /Incomplete jc4827w543r/);
  await assert.rejects(buildCatalog([release("firmware-4.1", "2026-04-01", assets)], output, async (_tag, directory) => {
    await writeFile(join(directory, factory), image);
    await writeFile(join(directory, "factory-sha256.txt"), `${"0".repeat(64)}  ${factory}\n`);
  }), /Invalid jc4827w543c factory image/);
});
