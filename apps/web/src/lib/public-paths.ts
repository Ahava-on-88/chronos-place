/** Routes that need no session (the middleware lets them through; the idle timeout skips them). */
export const PUBLIC_PATHS = [
  '/sign-in',
  '/consent',
  '/terms',
  '/privacy',
  '/account-deleted',
  // A trusted contact opens this from an email and needn't be a member (ADR-0034).
  '/safety/confirm',
];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
