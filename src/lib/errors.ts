// Standard error envelope: { error: { code, message } }
export type ErrorCode =
  | "BAD_REQUEST"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "INTERNAL_ERROR"
  | "UPSTREAM_ERROR";

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  VALIDATION_ERROR: 422,
  NOT_FOUND: 404,
  UPSTREAM_ERROR: 502,
  INTERNAL_ERROR: 500,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.statusCode = STATUS_BY_CODE[code];
  }
}

export const notFound = (msg: string) => new AppError("NOT_FOUND", msg);
export const badRequest = (msg: string) => new AppError("BAD_REQUEST", msg);
export const upstream = (msg: string) => new AppError("UPSTREAM_ERROR", msg);

export function toEnvelope(code: ErrorCode, message: string) {
  return { error: { code, message } };
}
