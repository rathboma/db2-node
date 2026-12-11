import { readDdmObjects } from '../protocol/ddm'
import type { DdmObject } from '../protocol/ddm'
import type { Dss, ReplyCollector } from '../protocol/dss'

/**
 * The reply objects of a request chain, one group per command that expects a
 * reply, in the order the commands were sent. Replies the server could not
 * tie to a request (correlation id 0) explain why the first unanswered
 * request failed, so they join that request's group.
 */
export function replyGroups(collector: ReplyCollector): DdmObject[][] {
  const objects = (dss: readonly Dss[]) => dss.flatMap((d) => readDdmObjects(d.payload))
  const groups = collector.expectedReplies.map((id) => objects(collector.repliesFor(id)))
  const stray = objects(collector.unattributed)
  if (stray.length > 0) (groups.find((g) => g.length === 0) ?? groups[0]!).push(...stray)
  return groups
}
