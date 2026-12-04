import { HttpException } from '@nestjs/common';

/**
 * An HttpException whose GraphQL error carries a stable machine code in
 * `extensions.originalError.code`. The frontend translates codes (see
 * dne-frontend `shared/lib/api-errors.ts`) instead of showing `message`,
 * which stays English for logs. Add new codes there in both languages.
 */
export function coded<E extends HttpException>(
  Exception: new (body: Record<string, unknown>) => E,
  code: string,
  message: string,
): E {
  // Nest's GraphQL layer only forwards a response body shaped like its
  // own ({ statusCode, message, error }) into extensions.originalError.
  const statusCode = new Exception({}).getStatus();
  return new Exception({ statusCode, message, error: code, code });
}

/** Digits only, so "+506 8888-1234" and "+50688881234" compare equal. */
export function phoneDigits(phone: string | null | undefined): string {
  return (phone ?? '').replace(/\D/g, '');
}
