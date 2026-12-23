export class CryptoError extends Error { constructor(readonly status: number, message: string) { super(message); } }
