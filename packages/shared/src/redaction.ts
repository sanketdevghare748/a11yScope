/**
 * Masks sensitive fields/tokens before DOM snippets or text payloads are sent to external AI providers.
 */
export function redactPii(input: string): string {
  if (!input) return input;

  return (
    input
      // Email addresses
      .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]')
      // Bearer / JWT tokens
      .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED_TOKEN]')
      .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED_JWT]')
      // Credit-card-like 13-19 digit sequences
      .replace(/\b(?:\d[ -]*?){13,19}\b/g, '[REDACTED_CARD]')
      // US SSN-like patterns
      .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED_SSN]')
      // Input value="..." attributes that might contain user secrets
      .replace(/(<input\b[^>]*\btype=["']?(?:password|email|tel|hidden)["']?[^>]*\bvalue=["'])[^"']*(["'])/gi, '$1[REDACTED_VALUE]$2')
  );
}
