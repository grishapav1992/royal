/** The disposable demo runs both services on this computer, including the owner's cabinet. */
export function listenHost(env: NodeJS.ProcessEnv = process.env) {
  return env.NODE_ENV === 'development' && env.ROYAL_DEMO_LOCAL === '1' ? '127.0.0.1' : '0.0.0.0';
}
