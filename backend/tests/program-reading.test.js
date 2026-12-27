'use strict';

/** What a program prints, whether it works it out, and the code that each print depends on. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { readProgram, shapeOf } = require('../src/services/agents/program-reading');

const figures = (text) => [...new Set(String(text).match(/\d[\d.]*/g) || [])].sort((a, b) => a - b).join(' ');

// [what it is, program, for each print or assertion: worked out?, figures of the code that feeds it]
const PROGRAMS = [
  ['media', 'd=[3,5,8,13]\nprint(sum(d)/len(d))', [[true, '3 5 8 13']]],
  ['datos sin usar', 'd=[3,5,8,13]\nprint(14.5/2)', [[true, '14.5 2']]],
  ['datos en comentario', '# datos: 3, 5, 8, 13\nprint(14.5/2)', [[true, '14.5 2']]],
  ['datos en función muerta', 'def media():\n    d=[3,5,8,13]\n    return sum(d)/4\nprint(14.5/2)', [[true, '14.5 2']]],
  ['if False', 'if False:\n    d=[3,5]\n    print(sum(d))\nprint(1+1)', [[true, '1 1']]],
  ['tras exit', 'import sys\nprint(1+1)\nsys.exit(0)\nprint(sum([3,5]))', [[true, '1 1']]],
  ['bucle', 'd=[3,5,8]\ns=0\nfor x in d:\n    s+=x\nprint(s)', [[true, '0 3 5 8']]],
  ['función con argumento', 'def media(xs):\n    return sum(xs)/len(xs)\nprint(media([3,5,8,13]))', [[true, '3 5 8 13']]],
  ['imprime dentro', 'def informe(xs):\n    print(sum(xs)/len(xs))\ninforme([3,5,8,13])', [[true, '3 5 8 13']]],
  ['función que usa lo de fuera', 'd=[3,5]\ndef total():\n    return sum(d)\nprint(total())', [[true, '3 5']]],
  ['main', 'def main():\n    d=[3,5]\n    m=sum(d)/2\n    print(m)\n\nif __name__ == "__main__":\n    main()', [[true, '3 5 2']]],
  ['append', 'd=[]\nd.append(3)\nd.append(5)\nprint(sum(d))', [[true, '3 5']]],
  ['diccionario', 'd={}\nd["a"]=3\nprint(d["a"]*2)', [[true, '2 3']]],
  ['tabla en texto', 'txt="""4 5 3\n5 5 4"""\nfilas=[list(map(int,l.split())) for l in txt.splitlines()]\nprint(sum(map(sum,filas)))', [[true, '4 5 3 5 5 4']]],
  ['varias asignaciones', 'x, y = [1,2], [3,4]\nprint(sum(x)+sum(y))', [[true, '1 2 3 4']]],
  ['f-string', 'd=[3,5]\nm=sum(d)/2\nprint(f"media = {m:.2f}")', [[true, '3 5 2']]],
  ['js', 'const d=[3,5,8];\nconst m = d.reduce((a,b)=>a+b,0)/d.length;\nconsole.log(m);', [[true, '0 3 5 8']], { javascript: true }],
  ['js función', 'function media(xs){\n  return xs.reduce((a,b)=>a+b,0)/xs.length;\n}\nconsole.log(media([3,5,8]));', [[true, '3 5 8 0']], { javascript: true }],
  ['js flecha', 'const media = (xs) => xs.reduce((a,b)=>a+b,0)/xs.length;\nconsole.log(media([3,5,8]));', [[true, '3 5 8 0']], { javascript: true }],
  ['js comentario', '// 3, 5, 8\nconsole.log(16/2);', [[true, '16 2']], { javascript: true }],
  ['js muerto', 'function media(){ const d=[3,5,8]; return 1; }\nconsole.log(16/2);', [[true, '16 2']], { javascript: true }],
  ['js último valor', 'const d=[3,5];\nd[0]*d[1]', [[true, '0 1 3 5']], { javascript: true, lastValue: true }],
  ['eco', 'print("2+2=5")', [[false, '2 2 5']]],
  ['pruebas', "def suma(a,b):\n    return a+b\n_check('dos', suma(2,2)==4)", [[true, '2 2 4']]],
  ['sort en sitio', 'd=[5,3]\nd.sort()\nprint(d[0])', [[true, '0 5 3']]],
];

for (const [name, code, want, how] of PROGRAMS) {
  test(`a program is read: ${name}`, () => {
    const { prints, checks } = readProgram(code, how);
    assert.deepEqual([...prints, ...checks].map(({ worked, feed }) => [worked, figures(feed)]), want.map(([worked, text]) => [worked, figures(text)]));
  });
}

test('the order of the prints is known only when each one runs once', () => {
  const inOrder = (code) => readProgram(code).inOrder;
  assert.equal(inOrder('print(1)\nprint(2)'), true);
  assert.equal(inOrder('def main():\n    print(1)\n    print(2)\nmain()'), true);
  assert.equal(inOrder('for i in range(3):\n    print(i)'), false);
  assert.equal(inOrder('def f():\n    print(1)\nf()\nprint(2)'), false);
});

test('the same program with other names is the same one', () => {
  assert.equal(shapeOf('d=[3,5]\nprint(sum(d)/len(d))'), shapeOf('datos = [3, 5]  # otra vez\nprint(sum(datos)/len(datos))'));
  assert.notEqual(shapeOf('d=[3,5]\nprint(sum(d)/len(d))'), shapeOf('d=[3,5]\nprint(sum(d)*len(d))'));
});

test('a long or broken program does not hold the server', () => {
  const chain = `${Array.from({ length: 6000 }, (_, i) => `v${i} = v${i - 1} + 1`).join('\n')}\nprint(v5999)`;
  const hostile = ['"'.repeat(50_000), '('.repeat(50_000), 'print('.repeat(9_000), 'a = b\n'.repeat(9_000), chain, `def f(a):\n    print(a)\n${'f(1)\n'.repeat(9_000)}`,
    'print(1)\n'.repeat(6_000), 'return 1\n'.repeat(6_000), `def f():\n${'    print(1)\n'.repeat(5_000)}f()`, 'if (a) {\n'.repeat(6_000), 'x.y(1)\n'.repeat(6_000)];
  for (const code of hostile) {
    const start = process.hrtime.bigint();
    readProgram(code);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(ms < 1500, `${Math.round(ms)} ms: ${code.slice(0, 30)}`);
  }
});
