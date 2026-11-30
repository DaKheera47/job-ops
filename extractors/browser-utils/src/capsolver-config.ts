/**
 * Server/extractor configuration only; never expose solver credentials to clients.
 * Every supported solve needs a proxy, so a key alone keeps the manual flow.
 */
export function isCapsolverConfigured(): boolean {
  return Boolean(
    process.env.CAPSOLVER_API_KEY?.trim() &&
      process.env.CAPSOLVER_PROXY?.trim(),
  );
}

export function getCapsolverProxyUrl(): string | undefined {
  if (!isCapsolverConfigured()) return undefined;
  const raw = process.env.CAPSOLVER_PROXY?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !url.hostname ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      throw new Error();
    }
    // URL#toString() appends "/", which CapSolver's proxy format does not show.
    return raw;
  } catch {
    // Proxy URLs can contain credentials. Never include the input in errors.
    throw new Error("CAPSOLVER_PROXY must be an HTTP(S) proxy URL.");
  }
}
