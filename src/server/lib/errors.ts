export type ErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'CAPACITY_EXCEEDED'
  | 'INVALID_TRANSITION'
  | 'HOLD_EXPIRED'
  | 'NOT_BOOKABLE'
  | 'PAYMENT_FAILED'
  | 'RATE_LIMITED'
  | 'MFA_REQUIRED'
  | 'MFA_ENROLLMENT_REQUIRED'
  | 'IP_NOT_ALLOWED'
  | 'INTERNAL_ERROR';

const STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  VALIDATION_ERROR: 422,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  CAPACITY_EXCEEDED: 409,
  INVALID_TRANSITION: 409,
  HOLD_EXPIRED: 410,
  NOT_BOOKABLE: 409,
  PAYMENT_FAILED: 402,
  RATE_LIMITED: 429,
  MFA_REQUIRED: 401,
  MFA_ENROLLMENT_REQUIRED: 403,
  IP_NOT_ALLOWED: 403,
  INTERNAL_ERROR: 500,
};

/** 도메인/애플리케이션 오류. API 계층에서 일관된 error format 으로 변환된다. */
export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
  get status(): number {
    return STATUS[this.code];
  }
}

export const notFound = (what: string) => new AppError('NOT_FOUND', `${what}을(를) 찾을 수 없습니다.`);
export const forbidden = (msg = '권한이 없습니다.') => new AppError('FORBIDDEN', msg);
