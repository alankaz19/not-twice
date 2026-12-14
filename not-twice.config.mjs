// The rules this repository holds itself to. See README.md, "Write a rule".
export default [
  {
    id: 'no-test-only',
    files: /\.test\.mjs$/,
    match: /\btest\.only\(/,
    message: 'Remove .only, otherwise the rest of the suite silently stops running.',
    bad: ["test.only('one case', () => {})"],
    good: ["test('one case', () => {})"],
  },
]
