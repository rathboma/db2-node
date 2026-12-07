import path from 'node:path'
import { layerOf } from './layers.js'

/** ESLint rule: stop a lower layer of src/ importing a higher one. */
export const layerImports = {
  meta: {
    type: 'problem',
    docs: { description: 'Imports only go down the architecture stack (README.md#architecture)' },
    schema: [],
    messages: {
      upward:
        '{{from}} (layer {{fromLayer}}) must not import {{to}} (layer {{toLayer}}). ' +
        'Imports only go down the stack; see README.md#architecture.',
    },
  },
  create(context) {
    const filename = context.filename
    const srcRoot = findSrcRoot(filename)
    if (!srcRoot) return {}
    const from = layerOf(toPosix(path.relative(srcRoot, filename)))
    if (!from) return {}

    function check(node) {
      const spec = node.source && node.source.value
      if (typeof spec !== 'string' || !spec.startsWith('.')) return
      const target = toPosix(path.relative(srcRoot, path.resolve(path.dirname(filename), spec)))
      const to = layerOf(target) ?? layerOf(`${target}.ts`)
      if (to && to.layer > from.layer) {
        context.report({
          node: node.source,
          messageId: 'upward',
          data: { from: from.name, fromLayer: from.layer, to: to.name, toLayer: to.layer },
        })
      }
    }

    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
    }
  },
}

function findSrcRoot(filename) {
  const parts = toPosix(filename).split('/')
  const i = parts.lastIndexOf('src')
  return i === -1 ? undefined : parts.slice(0, i + 1).join('/')
}

function toPosix(p) {
  return p.split(path.sep).join('/')
}
