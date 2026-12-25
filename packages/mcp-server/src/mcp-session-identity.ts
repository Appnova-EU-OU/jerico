import { timingSafeEqual } from 'node:crypto'

/** A session ID cannot be replayed under a different bearer or route scope. */
export function matchesMcpSessionIdentity(
  bound: { token: string; workspaceId: string; projectId: string },
  supplied: { token: string; workspaceId: string; projectId: string },
): boolean {
  if (bound.workspaceId !== supplied.workspaceId || bound.projectId !== supplied.projectId) return false
  const left = Buffer.from(bound.token)
  const right = Buffer.from(supplied.token)
  return left.length === right.length && timingSafeEqual(left, right)
}
