// A small zip reader for paid recipe downloads (no dependency). It reads stored and deflated
// entries only and refuses anything it cannot place safely: zip64, encrypted entries, symlinks,
// absolute or escaping paths, CRC or size mismatches, and archives over the size limits.
import { crc32, inflateRawSync } from "node:zlib";
import { lstat, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

const MAX_ENTRIES = 10_000;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;

function fail(message) { throw new Error(`Refused the recipe zip: ${message}`); }

export function safeEntryName(name) {
  if (!name || name.includes("\0") || name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  const parts = (name.endsWith("/") ? name.slice(0, -1) : name).split("/");
  return parts.every((part) => part !== "" && part !== "." && part !== "..");
}

export function readZip(input) {
  const buffer = Buffer.from(input);
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65_557); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) fail("it is not a zip file");
  const count = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  let position = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || directorySize === 0xffffffff || position === 0xffffffff) fail("zip64 archives are not supported");
  if (count > MAX_ENTRIES) fail("too many entries");
  if (position + directorySize > eocd) fail("the central directory is damaged");
  const entries = [];
  const names = new Set();
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    if (position + 46 > eocd || buffer.readUInt32LE(position) !== 0x02014b50) fail("the central directory is damaged");
    const flags = buffer.readUInt16LE(position + 8);
    const method = buffer.readUInt16LE(position + 10);
    const crc = buffer.readUInt32LE(position + 16);
    const compressedSize = buffer.readUInt32LE(position + 20);
    const size = buffer.readUInt32LE(position + 24);
    const nameLength = buffer.readUInt16LE(position + 28);
    const extraLength = buffer.readUInt16LE(position + 30);
    const commentLength = buffer.readUInt16LE(position + 32);
    const mode = buffer.readUInt32LE(position + 38) >>> 16;
    const localOffset = buffer.readUInt32LE(position + 42);
    const name = buffer.subarray(position + 46, position + 46 + nameLength).toString("utf8");
    position += 46 + nameLength + extraLength + commentLength;
    if (flags & 1) fail(`${name} is encrypted`);
    if (method !== 0 && method !== 8) fail(`${name} uses an unsupported compression method`);
    if ((mode & 0o170000) === 0o120000) fail(`${name} is a symlink`);
    if (!safeEntryName(name)) fail(`${JSON.stringify(name)} would land outside the folder`);
    // Folded to lower case: macOS and Windows folders usually ignore case, so A.md and a.md collide.
    const key = name.replace(/\/$/, "").toLowerCase();
    if (names.has(key)) fail(`${name} appears twice`);
    names.add(key);
    total += size;
    if (total > MAX_TOTAL_BYTES) fail("it is too large once extracted");
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) fail(`${name} has a damaged header`);
    const start = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    if (start + compressedSize > buffer.length) fail(`${name} is truncated`);
    entries.push({ name, directory: name.endsWith("/"), method, crc, size, data: buffer.subarray(start, start + compressedSize) });
  }
  // A file may not also be a folder that holds other entries (a and a/b.txt).
  const fileNames = new Set(entries.filter((entry) => !entry.directory).map((entry) => entry.name.toLowerCase()));
  for (const entry of entries) {
    const parts = entry.name.replace(/\/$/, "").toLowerCase().split("/");
    for (let depth = 1; depth < parts.length; depth += 1) {
      const parent = parts.slice(0, depth).join("/");
      if (fileNames.has(parent)) fail(`${parent} is both a file and a folder`);
    }
  }
  return entries.map((entry) => {
    if (entry.directory) return { name: entry.name, directory: true };
    let data;
    try { data = entry.method === 0 ? entry.data : inflateRawSync(entry.data, { maxOutputLength: Math.max(entry.size, 1) }); }
    catch { fail(`${entry.name} is damaged or larger than it says`); }
    if (data.length !== entry.size || crc32(data) !== entry.crc) fail(`${entry.name} is damaged`);
    return { name: entry.name, directory: false, data };
  });
}

// Every entry is read and checked before anything is written; the folder must not exist yet.
export async function extractZip(input, folder) {
  const entries = readZip(input);
  const root = resolve(folder);
  for (const entry of entries) {
    const target = resolve(root, entry.name);
    if (target !== root && !target.startsWith(root + sep)) fail(`${entry.name} would land outside the folder`);
  }
  const exists = await lstat(root).then(() => true, (error) => { if (error?.code === "ENOENT") return false; throw error; });
  if (exists) throw new Error(`${root} already exists; choose a new folder with --out`);
  await mkdir(dirname(root), { recursive: true });
  await mkdir(root);
  let files = 0;
  try {
    for (const entry of entries) {
      const target = join(root, entry.name);
      if (entry.directory) { await mkdir(target, { recursive: true }); continue; }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, entry.data, { flag: "wx", mode: 0o644 });
      files += 1;
    }
  } catch (error) {
    // This run made the folder, so a failure partway removes it and a retry can start clean.
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  return { folder: root, files };
}
