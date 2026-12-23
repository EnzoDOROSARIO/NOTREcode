/** The whole scope the compiler-flag test checks: one green file that imports nothing and exports nothing to call unused. */
const answer: number = 42
if (Number.isNaN(answer)) throw new Error('42 is a number')

export {}
