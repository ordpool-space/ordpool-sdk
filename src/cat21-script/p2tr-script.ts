/** Whether `script` is a P2TR output script: OP_1 (0x51), PUSH32 (0x20), then the 32-byte output key. */
export function isP2trScript(script: Uint8Array): boolean {
  return script.length === 34 && script[0] === 0x51 && script[1] === 0x20;
}
