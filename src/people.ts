export const STICKY_MARKER = "<!-- botfault:sticky -->";

export function isBot(login: string, type: string): boolean {
  if (type.toLowerCase() === "bot") return true;
  return /\[bot\]$/i.test(login);
}

export function isTrustedStickyAuthor(
  login: string,
  type: string,
  writer: { login: string; type: string } | null,
): boolean {
  if (isBot(login, type)) return true;
  if (!writer?.login) return false;
  return login.toLowerCase() === writer.login.toLowerCase();
}

export function trustedStickyComment<T extends { userLogin: string; userType: string; body: string }>(
  comments: readonly T[],
  writer: { login: string; type: string } | null,
): T | undefined {
  let botComment: T | undefined;
  for (const comment of comments) {
    if (!comment.body.includes(STICKY_MARKER)) continue;
    if (!isTrustedStickyAuthor(comment.userLogin, comment.userType, writer)) continue;
    if (writer?.login && comment.userLogin.toLowerCase() === writer.login.toLowerCase()) return comment;
    if (!botComment) botComment = comment;
  }
  return botComment;
}

export function isOurComment(body: string): boolean {
  return body.includes(STICKY_MARKER);
}
