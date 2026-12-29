// crypto.getRandomValues works on plain-HTTP LAN addresses;
// crypto.randomUUID does not, and this app is commonly run that way.
function randomIndex(max: number): number {
  const limit = 256 - (256 % max);
  const byte = new Uint8Array(1);
  do crypto.getRandomValues(byte);
  while (byte[0] >= limit);
  return byte[0] % max;
}

const pick = (alphabet: string, length: number) =>
  Array.from({ length }, () => alphabet[randomIndex(alphabet.length)]).join('');

export const randomId = (): string => pick('abcdefghijklmnopqrstuvwxyz0123456789', 24);

/** Temporary password without look-alike characters; it must be changed at first sign-in. */
export const temporaryPassword = (): string => pick('ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789', 14);
