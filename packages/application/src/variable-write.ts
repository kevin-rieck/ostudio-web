import type { OpcUaVariant } from "./index.js";

const integerRanges = {
  SByte: [-128, 127],
  Byte: [0, 255],
  Int16: [-32768, 32767],
  UInt16: [0, 65535],
  Int32: [-2147483648, 2147483647],
  UInt32: [0, 4294967295],
} as const;

export type ScalarWriteType =
  | keyof typeof integerRanges
  | "Boolean"
  | "Int64"
  | "UInt64"
  | "Float"
  | "Double"
  | "String"
  | "DateTime"
  | "ByteString";

export function normalizeScalarWrite(dataType: string, value: unknown): OpcUaVariant | undefined {
  if (Object.hasOwn(integerRanges, dataType)) {
    const [min, max] = integerRanges[dataType as keyof typeof integerRanges];
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) return;
  } else {
    switch (dataType) {
      case "Boolean":
        if (typeof value !== "boolean") return;
        break;
      case "Int64":
      case "UInt64": {
        if (
          typeof value !== "string" ||
          value.length > 20 ||
          !/^(?:0|-?[1-9]\d*)$/.test(value) ||
          value.trim() !== value
        )
          return;
        const integer = BigInt(value);
        if (dataType === "Int64" ? integer < -(2n ** 63n) || integer >= 2n ** 63n : integer < 0 || integer >= 2n ** 64n)
          return;
        break;
      }
      case "Float":
      case "Double":
        if (typeof value !== "number" || !Number.isFinite(value)) return;
        if (dataType === "Float") {
          const single = Math.fround(value);
          if (!Number.isFinite(single) || (single === 0 && value !== 0)) return;
          value = single;
        }
        break;
      case "String":
        if (typeof value !== "string" || value.length > 4096 || /[\uD800-\uDFFF]/u.test(value)) return;
        break;
      case "DateTime": {
        if (
          typeof value !== "string" ||
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) ||
          !value.endsWith("Z") ||
          value < "1601"
        )
          return;
        const iso = value.slice(0, 19) + "." + value.slice(20, -1).padEnd(3, "0") + "Z";
        const date = new Date(value);
        if (!Number.isFinite(date.getTime()) || date.toISOString() !== iso) return;
        value = iso;
        break;
      }
      case "ByteString":
        if (typeof value !== "string" || value.length > 4096 || !canonicalBase64(value)) return;
        break;
      default:
        return;
    }
  }
  return { dataType: dataType as ScalarWriteType, arrayType: "Scalar", value: value as string | number | boolean };
}

function canonicalBase64(value: string): boolean {
  return /^(?:[\da-zA-Z+/]{4})*(?:[\da-zA-Z+/][AQgw]==|[\da-zA-Z+/]{2}[AEIMQUYcgkosw048]=)?$(?![\s\S])/.test(value);
}

export function normalizeWriteNodeId(nodeId: string): string | undefined {
  if (nodeId.length > 512 || /[\uD800-\uDFFF]/u.test(nodeId)) return;
  const match = /^(?:ns=(\d+);)?([isgb])=([\s\S]*)$/.exec(nodeId);
  if (!match) return;
  const namespace = Number(match[1] ?? 0);
  if (namespace > 65535) return;
  const [, , kind, id = ""] = match;
  const prefix = `ns=${namespace};${kind}=`;
  if (kind === "i" && /^\d+$(?![\s\S])/.test(id) && Number(id) <= 4294967295) return prefix + Number(id);
  if (kind === "s" && id.length > 0) return prefix + id;
  if (kind === "g" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$(?![\s\S])/i.test(id))
    return prefix + id.toLowerCase();
  if (kind === "b" && id && canonicalBase64(id)) return prefix + id;
}
