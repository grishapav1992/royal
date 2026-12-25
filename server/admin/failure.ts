/** An unexpected error of the cabinet goes to the log: the owner sees only that the service is unavailable. Nothing of the request is written. */
export function logFailure(event: string, error: unknown, at = '') {
  const { name, message, code } = (error ?? {}) as { name?: unknown; message?: unknown; code?: unknown };
  console.error(JSON.stringify({ event, at, name: String(name ?? typeof error), ...(code === undefined ? {} : { code: String(code) }), message: String(message ?? '').slice(0, 300) }));
}
