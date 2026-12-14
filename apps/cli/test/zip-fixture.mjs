// Builds small zip files for tests, including unsafe ones the CLI must refuse.
import { crc32, deflateRawSync } from "node:zlib";

// files: [{ name, data?, mode?, store?, flags?, crc? }]
export function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const raw = Buffer.from(file.data ?? "");
    const method = file.store || file.name.endsWith("/") ? 0 : 8;
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const crc = file.crc ?? crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(file.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(file.flags ?? 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((file.mode ?? (file.name.endsWith("/") ? 0o40755 : 0o100644)) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

// A small, made-up series recipe. It is not a real Possible recipe.
export const demoRecipeFiles = [
  { name: "MANIFEST.md", data: "# Demo series recipe (test fixture)\n\nRemotion is free only for individuals and small companies; check its licence.\n" },
  { name: "GUIDE.md", data: "# Guide\n\nRender one episode from SERIES.md.\n\n## Steps\n\n1. Read SERIES.md.\n" },
  { name: "SERIES.md", data: "# Series\n\nA test town with two choices.\n" },
  { name: "episode/", data: "" },
  { name: "episode/scene.json", data: JSON.stringify({ scenes: 2 }) },
];
