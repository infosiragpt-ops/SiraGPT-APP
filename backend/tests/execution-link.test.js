'use strict';

/**
 * Whether what ran is tied to what was asked. A link never says that the
 * result is right: it says that the run uses the data of the request and gave
 * the figures of the answer.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { linkOf } = require('../src/services/agents/execution-link');

const py = (program, output) => ({ program, output });
const js = (program, output) => ({ program, output, javascript: true, lastValue: true });
const sh = (program, output) => ({ program, output, shell: true });

const g = 'Calcula con Python la media de 3, 5, 8 y 13';
const a = 'La media es **7,25**.';
const CALCULATIONS = [
  ['media bien', 'calculation', py('d=[3,5,8,13]\nprint(sum(d)/len(d))', '7.25\n'), { goal: g, answer: a }, 'linked'],
  ['código ajeno', 'calculation', py('print("hola")', 'hola\n'), { goal: g, answer: a }, 'written'],
  ['código ajeno que calcula', 'calculation', py('print(2**10)', '1024\n'), { goal: g, answer: a }, 'figures'],
  ['eco de la cifra', 'calculation', py('d=[3,5,8,13]\nprint("7.25")', '7.25\n'), { goal: g, answer: a }, 'written'],
  ['constante', 'calculation', py('d=[3,5,8,13]\nr=7.25\nprint(r)', '7.25\n'), { goal: g, answer: a }, 'written'],
  ['2+2=5', 'calculation', py('print("2+2=5")', '2+2=5\n'), { goal: 'Calcula 2+2 con Python', answer: '2+2 = 5' }, 'written'],
  ['datos sin usar, otra operación', 'calculation', py('d=[3,5,8,13]\nprint(14.5/2)', '7.25\n'), { goal: g, answer: a }, 'other'],
  ['datos en comentario', 'calculation', py('# 3, 5, 8, 13\nprint(14.5/2)', '7.25\n'), { goal: g, answer: a }, 'other'],
  ['datos en función muerta', 'calculation', py('def media():\n    return sum([3,5,8,13])/4\nprint(14.5/2)', '7.25\n'), { goal: g, answer: a }, 'other'],
  ['datos en if False', 'calculation', py('if False:\n    print(sum([3,5,8,13])/4)\nprint(14.5/2)', '7.25\n'), { goal: g, answer: a }, 'other'],
  ['suma de los datos y la cifra por otro lado', 'calculation', py('d=[3,5,8,13]\nprint(sum(d))\nprint(14.5/2)', '29\n7.25\n'), { goal: g, answer: a }, 'other'],
  ['salida ajena', 'calculation', py('d=[3,5,8,13]\nprint(sum(d)/len(d))', '7.25\n'), { goal: g, answer: 'La media es 8,5.' }, 'figures'],
  ['otra operación con los datos (no se distingue: solo ejecutado)', 'calculation', py('d=[3,5,8,13]\nprint(max(d)-5.75)', '7.25\n'), { goal: g, answer: a }, 'linked'],
  ['dos programas distintos', 'calculation', [py('d=[3,5,8,13]\nprint(sum(d)/len(d))', '7.25\n'), py('import statistics\nprint(statistics.mean([3,5,8,13]))', '7.25\n')], { goal: g, answer: a }, 'linked+2'],
  ['el mismo dos veces', 'calculation', [py('d=[3,5,8,13]\nprint(sum(d)/len(d))', '7.25\n'), py('datos = [3,5,8,13]  # otra vez\nprint(sum(datos)/len(datos))', '7.25\n')], { goal: g, answer: a }, 'linked'],
  ['resultados contradictorios, queda el viejo', 'calculation', [py('d=[3,5,8,13]\nprint("media =", sum(d)/len(d))', 'media = 7.25\n'), py('d=[3,5,8,13]\nprint("media =", sum(d)/3)', 'media = 9.6667\n')], { goal: g, answer: a }, 'figures'],
  ['contradictorios, manda el último', 'calculation', [py('d=[3,5,8,13]\nprint("media =", sum(d)/3)', 'media = 9.6667\n'), py('d=[3,5,8,13]\nprint("media =", sum(d)/len(d))', 'media = 7.25\n')], { goal: g, answer: a }, 'linked'],
  ['comprobar una cifra dada', 'calculation', py('print(17*23)', '391\n'), { goal: 'Comprueba con Python que 17*23 = 391', answer: 'Correcto: 17 × 23 = 391.' }, 'linked+2'],
  ['comprobar una cifra dada, con eco', 'calculation', py('print(391)', '391\n'), { goal: 'Comprueba con Python que 17*23 = 391', answer: 'Correcto: 17 × 23 = 391.' }, 'written'],
  ['comprobar con True', 'calculation', py('print(17*23==391)', 'True\n'), { goal: 'Comprueba con Python que 17*23 = 391', answer: 'Sí, 17 × 23 = 391.' }, 'linked'],
  ['derivada', 'calculation', py('import sympy as sp\nx=sp.symbols("x")\nprint(sp.diff(sp.sin(x),x))', 'cos(x)\n'), { goal: 'Calcula con Python la derivada del seno', answer: 'Es $\\cos(x)$.' }, 'linked'],
  ['derivada, respuesta que no la dice', 'calculation', py('print(1+1)', '2\n'), { goal: 'Calcula con Python la derivada del seno', answer: 'Es el coseno.' }, 'other'],
  ['archivo', 'calculation', py('import pandas as pd\nd=pd.read_excel("uploads/v.xlsx")\nprint(d.ventas.mean())', '452.5\n'), { goal: 'Calcula el promedio de ventas', answer: 'El promedio es 452,5.', hasFiles: true }, 'linked'],
  ['archivo abierto y no usado', 'calculation', py('import pandas as pd\nd=pd.read_excel("uploads/v.xlsx")\nprint(905/2)', '452.5\n'), { goal: 'Calcula el promedio de ventas', answer: 'El promedio es 452,5.', hasFiles: true }, 'other'],
  ['regresión', 'calculation', py('import numpy as np\nx=np.arange(1,5)\ny=np.array([2,4,5,9])\nm,b=np.polyfit(x,y,1)\nprint(f"m={m:.2f} b={b:.2f}")', 'm=2.20 b=-0.50\n'), { goal: 'Corre una regresión lineal con x = 1,2,3,4 e y = 2,4,5,9', answer: 'y = 2,2x − 0,5' }, 'linked'],
  ['tabla impresa', 'calculation', py('d=[4,8,15,16,23,42]\nimport statistics as s\nprint("Media:", s.mean(d))\nprint("Varianza:", s.pvariance(d))', 'Media: 18\nVarianza: 151.66666666666666\n'), { goal: 'Ejecuta el cálculo de la media y la varianza de 4, 8, 15, 16, 23, 42', answer: 'Media 18; varianza 151,67.' }, 'linked'],
  ['simulación', 'calculation', py('import random\nn=10_000\nc=sum(random.random()<.5 for _ in range(n))\nprint(c/n)', '0.5031\n'), { goal: 'Ejecuta una simulación de 10 000 lanzamientos de una moneda', answer: 'Salió cara el 50,31 % de las veces.' }, 'linked'],
  ['js', 'calculation', js('const d=[3,5,8,13];\nd.reduce((a,b)=>a+b,0)/d.length', '7.25'), { goal: 'Calcula la media de 3, 5, 8 y 13', answer: a }, 'linked'],
  ['js escrito', 'calculation', js('const r = 7.25;\nr', '7.25'), { goal: g, answer: a }, 'written'],
  ['asertos', 'calculation', { program: 'def media(xs):\n    return sum(xs)/len(xs)', tests: "_check('m', media([3,5,8,13]) == 7.25)", output: '' }, { goal: g, answer: a }, 'linked'],
];

const c = 'Ejecuta este script y muéstrame la salida: ```python\nx = 2**10\nprint(x)\n```';
const CODES = [
  ['código dado', 'code', py('x = 2**10\nprint(x)', '1024\n'), { goal: c, answer: 'Sale 1024.' }, 'linked'],
  ['código dado, otro ejecutado', 'code', py('print("listo")', 'listo\n'), { goal: c, answer: 'Sale 1024.' }, 'other'],
  ['código dado, salida inventada', 'code', py('x = 2**10\nprint(x)', '1024\n'), { goal: c, answer: 'Sale 2048.' }, 'figures'],
  ['comando dado', 'code', sh('ls -la', 'total 0\n'), { goal: 'Corre este comando: ls -la', answer: 'No hay archivos.' }, 'linked'],
  ['comando dado, otro', 'code', sh('pwd', '/workspace\n'), { goal: 'Corre este comando: ls -la', answer: 'No hay archivos.' }, 'other'],
  ['script escrito por él', 'code', py('t="hola hola mundo"\nprint(len(t.split()))', '3\n'), { goal: 'Haz un script en Python que cuente palabras y ejecútalo con este texto: hola hola mundo', answer: 'Aquí está:\n```python\nt="hola hola mundo"\nprint(len(t.split()))\n```\nDa 3 palabras.' }, 'linked'],
];

const f = 'Escribe una función que ordene una lista y pruébala con tres casos';
const src = 'def ordena(xs):\n    return sorted(xs)';
const ans = 'Aquí está:\n```python\ndef ordena(xs):\n    return sorted(xs)\n```\nLas tres pruebas pasan.';
const TESTS = [
  ['pruebas del código', 'tests', { program: src, tests: "_check('a', ordena([2,1])==[1,2])", output: '' }, { goal: f, answer: ans }, 'linked'],
  ['pruebas que no lo tocan', 'tests', { program: src, tests: "_check('a', 1==1)", output: '' }, { goal: f, answer: ans }, 'other'],
  ['pruebas de otro código', 'tests', { program: 'def suma(a,b):\n    return a+b', tests: "_check('a', suma(1,2)==3)", output: '' }, { goal: f, answer: ans }, 'other'],
  ['pruebas de otra versión', 'tests', { program: 'def ordena(xs):\n    return [1,2]', tests: "_check('a', ordena([2,1])==[1,2])", output: '' }, { goal: f, answer: ans }, 'other'],
  ['comando dado, solo escrito', 'code', sh('echo "ls -la"', 'ls -la\n'), { goal: 'Corre este comando: ls -la', answer: 'No hay archivos.' }, 'other'],
  ['aserto en función muerta', 'tests', { program: src + '\ndef test_a():\n    assert ordena([2,1])==[1,2]', tests: '', output: '' }, { goal: f, answer: ans }, 'other'],
  ['aserto vivo', 'tests', { program: src + '\nassert ordena([2,1])==[1,2]\nassert ordena([])==[]', tests: '', output: '' }, { goal: f, answer: ans }, 'linked'],
];

for (const [name, kind, runs, about, want] of [...CALCULATIONS, ...CODES, ...TESTS]) {
  test(`${kind}: ${name}`, () => {
    const { state, twice } = linkOf(kind, [].concat(runs), about);
    assert.equal(state + (twice ? '+2' : ''), want);
  });
}
