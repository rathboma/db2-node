import path from 'node:path'
import { layerOf } from './layers.js'

/** ESLint rule: imports in src/ only go down the stack (DEVELOPMENT.md#architecture). */
export const layerImports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Imports only go down the architecture stack (DEVELOPMENT.md#architecture)',
    },
    schema: [],
    messages: {
      upward:
        '{{from}} (layer {{fromLayer}}) must not import {{to}} (layer {{toLayer}}). ' +
        'Imports only go down the stack; see DEVELOPMENT.md#architecture.',
      unlayered: 'src/{{file}} is not in a layer. Add its folder to eslint/layers.js.',
      dynamic: 'Dynamic import() needs a string literal so the layer rule can check it.',
    },
  },
  create(context) {
    const srcRoot = path.join(context.cwd, 'src')
    const rel = path.relative(srcRoot, context.filename)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return {}
    const from = layerOf(toPosix(rel))

    function check(node) {
      const source = node.source
      if (!source) return
      const spec = literal(source)
      if (spec === undefined) {
        if (node.type === 'ImportExpression') context.report({ node: source, messageId: 'dynamic' })
        return
      }
      if (!spec.startsWith('.')) return
      const target = toPosix(
        path.relative(srcRoot, path.resolve(path.dirname(context.filename), spec)),
      )
      const to = layerOf(target)
      if (from && to && to.layer > from.layer) {
        context.report({
          node: source,
          messageId: 'upward',
          data: { from: from.name, fromLayer: from.layer, to: to.name, toLayer: to.layer },
        })
      }
    }

    return {
      Program(node) {
        if (!from) context.report({ node, messageId: 'unlayered', data: { file: toPosix(rel) } })
      },
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
    }
  },
}

function literal(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked
  }
  return undefined
}

function toPosix(p) {
  return p.split(path.sep).join('/')
}
