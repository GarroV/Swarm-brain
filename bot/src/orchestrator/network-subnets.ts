import { createHash } from "node:crypto";

/**
 * Sixteen small, isolated meeting networks in an operator-reserved private /24.
 */
export function meetingSubnets(pool: string, name: string): readonly string[] {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.0\/24$/u.exec(pool);
  if (match === null) {
    throw new Error("meeting network pool must be an aligned private IPv4 /24");
  }
  const a = Number(match[1]),
    b = Number(match[2]),
    c = Number(match[3]);
  if ([a, b, c].some((part) => part > 255)) throw new Error("invalid meeting network pool octet");
  const isPrivateRange = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  if (!isPrivateRange) throw new Error("meeting network pool must use a private IPv4 range");
  const slots = 16;
  const start = createHash("sha256").update(name).digest().readUInt16BE(0) % slots;
  return Array.from(
    { length: slots },
    (_, index) => [a, b, c, ((start + index) % slots) * 16].join(".") + "/28",
  );
}
