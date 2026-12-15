import { crc32 } from "node:zlib";

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

const version = 20;
const dosDate = 0x21; // 1980-01-01, the earliest DOS date.
const utf8Flag = 1 << 11;
const maxZip32Value = 0xfffffffe;

/** ZIP32 with stored entries. PDF streams are already compressed. */
export function createStoredZip(entries: readonly ZipEntry[]) {
  if (entries.length >= 0xffff) throw new RangeError("Too many entries for a ZIP32 archive");

  const files: Uint8Array[] = [];
  const directory: Buffer[] = [];
  let fileOffset = 0;
  let directorySize = 0;

  for (const { name, bytes } of entries) {
    const filename = Buffer.from(name, "utf8");
    const nextOffset = fileOffset + 30 + filename.length + bytes.byteLength;
    if (filename.length > 0xffff || nextOffset > maxZip32Value) {
      throw new RangeError("ZIP32 entry exceeds archive limits");
    }
    const checksum = crc32(bytes);

    const local = Buffer.alloc(30 + filename.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(version, 4);
    local.writeUInt16LE(utf8Flag, 6);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(bytes.byteLength, 18);
    local.writeUInt32LE(bytes.byteLength, 22);
    local.writeUInt16LE(filename.length, 26);
    filename.copy(local, 30);
    files.push(local, bytes);

    const central = Buffer.alloc(46 + filename.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(version, 4);
    central.writeUInt16LE(version, 6);
    local.copy(central, 8, 6, 28); // Matching flags, method, time, CRC, sizes and filename length.
    central.writeUInt32LE(fileOffset, 42);
    filename.copy(central, 46);
    directory.push(central);

    fileOffset = nextOffset;
    directorySize += central.length;
  }

  const end = Buffer.alloc(22);
  if (fileOffset + directorySize + end.length > maxZip32Value) {
    throw new RangeError("ZIP32 archive exceeds size limit");
  }
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(fileOffset, 16);

  return Buffer.concat([...files, ...directory, end]);
}
