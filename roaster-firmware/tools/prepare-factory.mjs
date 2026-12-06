import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const build = resolve(dirname(fileURLToPath(import.meta.url)), "../build");
const components = [
  [0x0, "roaster-firmware.ino.bootloader.bin", 0x8000],
  [0x8000, "roaster-firmware.ino.partitions.bin", 0x9000],
  [0xe000, "boot_app0.bin", 0x10000],
  [0x10000, "roaster-firmware.ino.bin", 0x200000],
];

export async function prepareFactory(buildDirectory = build, board = "jc4827w543c") {
  if (!["jc4827w543c", "jc4827w543r"].includes(board)) {
    throw new Error(`Unsupported factory board: ${board}`);
  }
  const factoryName = `roaster-firmware-${board}-factory.bin`;
  const checksumName = board === "jc4827w543c" ? "factory-sha256.txt" : `factory-${board}-sha256.txt`;
  const source = join(buildDirectory, ".arduino");
  const options = JSON.parse(await readFile(join(source, "build.options.json"), "utf8"));
  if (!options.fqbn?.startsWith("esp32:esp32:esp32s3:") ||
      !options.fqbn.includes("FlashMode=dio") ||
      !options.fqbn.includes("FlashSize=4M") ||
      !options.fqbn.includes("PartitionScheme=no_fs") ||
      !options.customBuildProperties?.includes(`-DROASTER_TARGET_BOARD=ROASTER_BOARD_${board.toUpperCase()}`)) {
    throw new Error(`Build options do not match the ${board.toUpperCase()} factory target`);
  }
  const args = (await readFile(join(source, "flash_args"), "utf8")).trim().split(/\r?\n/);
  const expected = [
    "--flash-mode dio --flash-freq 80m --flash-size 4MB",
    ...components.map(([offset, name]) => `0x${offset.toString(16)} ${name}`),
  ];
  if (args.join("\n") !== expected.join("\n")) {
    throw new Error("Arduino flash arguments do not match the expected factory layout");
  }
  const partitionCsv = await readFile(join(source, "partitions.csv"), "utf8");
  for (const entry of [
    /^nvs\s*,\s*data\s*,\s*nvs\s*,\s*0x9000\s*,\s*0x5000\s*,/m,
    /^otadata\s*,\s*data\s*,\s*ota\s*,\s*0xe000\s*,\s*0x2000\s*,/m,
    /^app0\s*,\s*app\s*,\s*ota_0\s*,\s*0x10000\s*,\s*0x1[fF]0000\s*,/m,
    /^app1\s*,\s*app\s*,\s*ota_1\s*,\s*0x200000\s*,\s*0x1[fF]0000\s*,/m,
  ]) {
    if (!entry.test(partitionCsv)) throw new Error("Unexpected factory partition layout");
  }
  const table = await readFile(join(source, "roaster-firmware.ino.partitions.bin"));
  const expectedPartitions = [
    ["nvs", 1, 2, 0x9000, 0x5000],
    ["otadata", 1, 0, 0xe000, 0x2000],
    ["app0", 0, 0x10, 0x10000, 0x1f0000],
    ["app1", 0, 0x11, 0x200000, 0x1f0000],
    ["coredump", 1, 3, 0x3f0000, 0x10000],
  ];
  if (table.length < expectedPartitions.length * 32) throw new Error("Truncated partition table");
  for (const [index, [name, type, subtype, offset, size]] of expectedPartitions.entries()) {
    const entry = table.subarray(index * 32, (index + 1) * 32);
    if (entry.readUInt16LE(0) !== 0x50aa || entry[2] !== type || entry[3] !== subtype ||
        entry.readUInt32LE(4) !== offset || entry.readUInt32LE(8) !== size ||
        entry.subarray(12, 28).toString("ascii").replace(/\0.*$/, "") !== name) {
      throw new Error(`Unexpected binary partition entry: ${name}`);
    }
  }
  const mergedPath = join(source, "roaster-firmware.ino.merged.bin");
  const merged = await readFile(mergedPath);
  if (merged.length !== 0x400000) throw new Error("Factory image must be exactly 4 MB");
  let end = 0;
  for (const [offset, name, limit] of components) {
    const component = await readFile(join(source, name));
    if (!component.length || offset + component.length > limit ||
        !merged.subarray(offset, offset + component.length).equals(component)) {
      throw new Error(`Factory image does not match ${name} at 0x${offset.toString(16)}`);
    }
    if (!merged.subarray(end, offset).every((byte) => byte === 0xff)) {
      throw new Error(`Unexpected data before ${name} in factory image`);
    }
    end = offset + component.length;
  }
  if (!merged.subarray(end).every((byte) => byte === 0xff)) {
    throw new Error("Unexpected data after application in factory image");
  }
  const ota = await readFile(join(buildDirectory, "roaster-firmware.bin"));
  if (!ota.equals(await readFile(join(source, "roaster-firmware.ino.bin")))) {
    throw new Error("Factory and OTA applications do not match");
  }
  const digest = createHash("sha256").update(merged).digest("hex");
  await copyFile(mergedPath, join(buildDirectory, factoryName));
  await writeFile(join(buildDirectory, checksumName), `${digest}  ${factoryName}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const board = process.argv[2] || "jc4827w543c";
  await prepareFactory(build, board);
  console.log(`Validated ${join(build, `roaster-firmware-${board}-factory.bin`)}`);
}
