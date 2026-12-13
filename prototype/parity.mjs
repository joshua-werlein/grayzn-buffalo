// Run only via node --test prototype/parity.mjs, with the same two private roots.
// Test modules are imported unchanged. Only their API imports are intercepted.
import {registerHooks} from 'node:module'
import {counts} from './mirror.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

const files=['frozen','safety','historical','ownership'].map(v=>new URL('./'+v+'.test.mjs',import.meta.url).href)
registerHooks({
  resolve(specifier,ctx,next) {
    if(files.includes(ctx.parentURL) && ['./decision.mjs','./validate.mjs'].includes(specifier))
      return next('./mirror.mjs',ctx)
    return next(specifier,ctx)
  }
})
for(const file of files) await import(file)
test('Parity harness coverage and explicit expanded-format size vetoes',()=>{
  console.log('Mirror comparisons',JSON.stringify(counts))
  assert.ok(counts.read>=210 && counts.decide>=175 && counts.simulate>=175 && counts.invalid>0)
  assert.deepEqual(counts.capacity,['Raw limit','Candidate limit'])
})
