/**
 * Resolves the AccessFlow API base URL cleanly across localhost, Linux VMs, and Windows Docker Desktop:
 * - If NEXT_PUBLIC_API_URL is set to an explicit non-localhost URL, uses it.
 * - Otherwise infers the current browser's hostname on port 4000 so prebuilt Docker images work on any host IP.
 */
export function getApiUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (configured && !configured.includes('localhost') && !configured.includes('127.0.0.1')) {
    return configured.replace(/\/$/, '');
  }
  if (typeof window !== 'undefined') {
    return `${window.location.protocol}//${window.location.hostname}:4000`;
  }
  return configured || 'http://localhost:4000';
}
