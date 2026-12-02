export function collectSecretsFromWiz(
  wizRaw: Record<string, unknown> | null | undefined,
  resolvedWiz?: Record<string, unknown> | null,
): string[];

export function redactString(text: string, extraSecrets?: string[]): string;
export function redactUrl(rawUrl: string, extraSecrets?: string[]): string;

export function redactHeaders<T extends Array<{ name: string; value?: string }> | Record<string, unknown>>(
  headers: T,
  extraSecrets?: string[],
): T;

export function redactObject<T>(value: T, extraSecrets?: string[]): T;
export function redactHarEntry<T>(entry: T, extraSecrets?: string[]): T;
