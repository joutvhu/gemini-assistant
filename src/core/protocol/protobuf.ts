export interface ProtoField {
  f: number;
  wt: "varint" | "i64" | "bytes" | "i32";
  v?: bigint;
  b?: Uint8Array;
}

export class ProtoWriter {
  private chunks: Uint8Array[] = [];

  private writeVarintRaw(value: number | bigint): void {
    let v = typeof value === "bigint" ? value : BigInt(value);
    if (v < 0n) {
      v = BigInt.asUintN(64, v);
    }
    const bytes: number[] = [];
    while (v >= 0x80n) {
      bytes.push(Number(v & 0x7fn) | 0x80);
      v >>= 7n;
    }
    bytes.push(Number(v));
    this.chunks.push(Uint8Array.from(bytes));
  }

  varint(fieldNumber: number, value: number | bigint): this {
    this.writeVarintRaw((fieldNumber << 3) | 0);
    this.writeVarintRaw(value);
    return this;
  }

  bytes(fieldNumber: number, value: Uint8Array): this {
    this.writeVarintRaw((fieldNumber << 3) | 2);
    this.writeVarintRaw(value.length);
    this.chunks.push(value);
    return this;
  }

  string(fieldNumber: number, value: string): this {
    return this.bytes(fieldNumber, Buffer.from(value, "utf8"));
  }

  message(fieldNumber: number, build: (w: ProtoWriter) => void): this {
    const child = new ProtoWriter();
    build(child);
    return this.bytes(fieldNumber, child.finish());
  }

  finish(): Uint8Array {
    return Buffer.concat(this.chunks);
  }
}

export function decodeProtoFields(buf: Uint8Array): ProtoField[] | null {
  const fields: ProtoField[] = [];
  let pos = 0;
  while (pos < buf.length) {
    let tag = 0n;
    let shift = 0n;
    while (pos < buf.length) {
      const b = buf[pos++];
      tag |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7n;
      if (shift > 63n) return null;
    }
    const fieldNum = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (fieldNum <= 0) return null;

    if (wireType === 0) {
      let val = 0n;
      let s = 0n;
      while (pos < buf.length) {
        const b = buf[pos++];
        val |= BigInt(b & 0x7f) << s;
        if (!(b & 0x80)) break;
        s += 7n;
        if (s > 63n) return null;
      }
      fields.push({ f: fieldNum, wt: "varint", v: val });
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) return null;
      fields.push({
        f: fieldNum,
        wt: "i64",
        b: buf.subarray(pos, pos + 8),
      });
      pos += 8;
    } else if (wireType === 2) {
      let len = 0;
      let s = 0;
      while (pos < buf.length) {
        const b = buf[pos++];
        len |= (b & 0x7f) << s;
        if (!(b & 0x80)) break;
        s += 7;
        if (s > 35) return null;
      }
      if (len < 0 || pos + len > buf.length) return null;
      fields.push({
        f: fieldNum,
        wt: "bytes",
        b: buf.subarray(pos, pos + len),
      });
      pos += len;
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) return null;
      fields.push({
        f: fieldNum,
        wt: "i32",
        b: buf.subarray(pos, pos + 4),
      });
      pos += 4;
    } else {
      return null;
    }
  }
  return pos === buf.length ? fields : null;
}

export function findField(
  fields: ProtoField[] | null,
  fieldNum: number,
): ProtoField | undefined {
  return fields?.find((x) => x.f === fieldNum);
}

export function findAllFields(
  fields: ProtoField[] | null,
  fieldNum: number,
): ProtoField[] {
  return fields?.filter((x) => x.f === fieldNum) ?? [];
}

export function fieldAsString(field?: ProtoField): string | undefined {
  if (!field || field.wt !== "bytes" || !field.b) return undefined;
  return Buffer.from(field.b).toString("utf8");
}

export function fieldAsSubMessage(field?: ProtoField): ProtoField[] | null {
  if (!field || field.wt !== "bytes" || !field.b) return null;
  return decodeProtoFields(field.b);
}
