import { ArchiveError } from './contract';

export function createJobId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function progressScale(completed: number, total: number): string {
  return `scaleX(${total > 0 ? completed / total : 0})`;
}

export function errorMessage(caught: unknown, fallback: string): string {
  return caught instanceof Error ? caught.message : fallback;
}

export function isPasswordError(caught: unknown): caught is ArchiveError {
  return (
    caught instanceof ArchiveError &&
    (caught.code === 'password_required' || caught.code === 'wrong_password')
  );
}
