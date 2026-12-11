import { builtinRules } from 'eslint/use-at-your-own-risk'
import { layerImports } from './layer-imports.js'

// The core max-lines rules under a second name, so one file can have a soft
// limit (warn) and a hard limit (error) at the same time.
export default {
  meta: { name: 'better-db2-local' },
  rules: {
    'layer-imports': layerImports,
    'max-lines-soft': builtinRules.get('max-lines'),
    'max-lines-per-function-soft': builtinRules.get('max-lines-per-function'),
  },
}
