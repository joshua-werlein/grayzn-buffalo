// The only deployable foundation entry. Bindings retained by --keep-vars
// cannot select a writer. Separate evaluations have no binding here.
import worker from './worker.js'
import containment from './containment.js'

const legacy = env => ({...env, SPECIALS_STRUCTURED_FORMAT: 'legacy'})

// One primary read per background invocation. No pins are expected at this
// stage. A sealed projection can publish on a later reconcile even with its
// writer off. A pending one can retire or block other proposals. Do neither.
// A concurrent writer is outside this boundary. Quiesce it before rollback.
async function background(env) {
  try {
    const pin = await env.DB.prepare(
      "SELECT 1 AS present FROM special_imports WHERE classification_reason LIKE 'section-proof/%' LIMIT 1"
    ).first()
    if (pin === null) return worker
  } catch {
    console.error('Cannot verify the import format. Background work held.')
  }
  return containment
}

export default {
  fetch(request, env, ctx) {
    return worker.fetch(request, legacy(env), ctx)
  },
  async scheduled(controller, env, ctx) {
    return (await background(env)).scheduled(controller, legacy(env), ctx)
  },
  async queue(batch, env, ctx) {
    return (await background(env)).queue(batch, legacy(env), ctx)
  },
}
