import { setTimeout as sleep } from 'node:timers/promises'
import type nock from 'nock'

/**
 * Creates a nock reply function that waits `delayMs` before sending the
 * whole response (status, headers and body).
 *
 * Since nock 15, `.delay()` only delays the response body, so the headers
 * arrive immediately and axios reports an aborted stream rather than a
 * request timeout. Use this to simulate a server that is slow to respond.
 */
export function delayedReply(delayMs: number, statusCode: number, body?: nock.ReplyBody) {
  return async (): Promise<nock.ReplyFnResult> => {
    await sleep(delayMs)
    return body === undefined ? [statusCode] : [statusCode, body]
  }
}
