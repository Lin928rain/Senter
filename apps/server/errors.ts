export class AppError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function ensure(condition: unknown, message: string, status = 400, code = 'INVALID_INPUT'): asserts condition {
  if (!condition) throw new AppError(status, code, message)
}

export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
