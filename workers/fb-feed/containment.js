// Emergency alternative entry for a separately authorized post-write hold.
// Keep the compatible website. Do not refresh, expire, prune, notify, or
// acknowledge triggers as successful. Stop the consumer before a long hold.
import worker from './worker.js'
import {WEBHOOK_PATH} from './webhook.js'

export default {
  fetch(request, env, ctx) {
    if (new URL(request.url).pathname === WEBHOOK_PATH) {
      return new Response(null, {status: 503, headers: {'Cache-Control': 'no-store'}})
    }
    return worker.fetch(request, {FB_KV: env.FB_KV}, ctx)
  },
  scheduled() {
    console.error('Facebook background processing suspended. Review recovery status.')
  },
  queue(batch) {
    console.error('Facebook trigger deferred. Check consumer and dead letter queue.')
    batch.retryAll({delaySeconds: 900})
  },
}
