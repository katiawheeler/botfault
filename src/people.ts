export const STICKY_MARKER = "<!-- botfault:sticky -->";

export function isBot(login: string, type: string): boolean {
  if (type.toLowerCase() === "bot") return true;
  return /\[bot\]$/i.test(login);
}

export function isOurComment(body: string): boolean {
  return body.includes(STICKY_MARKER);
}
