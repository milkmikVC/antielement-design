export class StoreError extends Error {
  readonly statusCode: 400 | 404 | 409 | 423;
  readonly code?: string;

  constructor(statusCode: 400 | 404 | 409 | 423, message: string, code?: string) {
    super(message);
    this.name = 'StoreError';
    this.statusCode = statusCode;
    if (code) {
      this.code = code;
    }
  }
}
