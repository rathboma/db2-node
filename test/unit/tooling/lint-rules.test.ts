import path from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

// Checks that the README's file-size and layering rules are enforced by lint.
const root = path.resolve(import.meta.dirname, '../../..')
const eslint = new ESLint({ cwd: root })

async function lint(file: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath: path.join(root, file) })
  return result!.messages.map((m) => ({ rule: m.ruleId, severity: m.severity }))
}

const linesOf = (n: number) =>
  Array.from({ length: n }, (_, i) => `export const v${i} = ${i}`).join('\n') + '\n'

describe('lint rules', () => {
  it('fails a 501-line source file', async () => {
    expect(await lint('src/protocol/big.ts', linesOf(501))).toContainEqual({
      rule: 'max-lines',
      severity: 2,
    })
  })

  it('warns over 300 lines and passes at 500', async () => {
    const messages = await lint('src/protocol/medium.ts', linesOf(500))
    expect(messages).toEqual([{ rule: 'local/max-lines-soft', severity: 1 }])
  })

  it('exempts generated files from line limits', async () => {
    expect(await lint('src/protocol/ddm/codepoints.generated.ts', linesOf(900))).toEqual([])
  })

  it('allows tests up to 800 lines', async () => {
    expect(await lint('test/unit/x.test.ts', linesOf(800))).toEqual([])
    expect(await lint('test/unit/x.test.ts', linesOf(801))).toContainEqual({
      rule: 'max-lines',
      severity: 2,
    })
  })

  it.each([
    ['src/transport/socket.ts', '../protocol/dss/header'],
    ['src/protocol/dss/header.ts', '../commands/excsat'],
    ['src/protocol/ddm/reader.ts', '../../session/session'],
    ['src/session/session.ts', '../statement/cursor'],
    ['src/trace/format.ts', '../transport/socket'],
    ['src/statement/cursor.ts', '../index'],
  ])('fails an upward import from %s to %s', async (file, spec) => {
    const messages = await lint(file, `import { x } from '${spec}'\nexport const y = x\n`)
    expect(messages).toContainEqual({ rule: 'local/layer-imports', severity: 2 })
  })

  it.each([
    ['src/protocol/commands/excsat.ts', '../ddm/writer'],
    ['src/session/session.ts', '../protocol/commands/excsat'],
    ['src/types/decimal.ts', '../encoding/registry'],
    ['src/client/client.ts', '../trace'],
    ['src/index.ts', './client/client'],
  ])('allows %s to import %s', async (file, spec) => {
    expect(await lint(file, `import { x } from '${spec}'\nexport const y = x\n`)).toEqual([])
  })

  it('forbids any in src', async () => {
    expect(await lint('src/types/x.ts', 'export const x: any = 1\n')).toContainEqual({
      rule: '@typescript-eslint/no-explicit-any',
      severity: 2,
    })
  })
})
