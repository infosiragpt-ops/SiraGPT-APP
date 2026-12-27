'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const {
  isSoftwareBuildRequest,
  isExplicitDocumentRequest,
  isCopyOrDataAsk,
  shouldBlockOfficeCreateDocument,
  E_SOFTWARE_CODE,
} = require('../src/services/agents/software-build-intent');
const { isCodeOnlyRequest, readCodingRequest } = require('../src/services/agents/coding-request');
const { buildDocumentDeliveryPolicy } = require('../src/services/agents/document-delivery-policy');
const { shouldRunAgentRunner, isRunnerOnlyDocumentTurn } = require('../src/services/agent-runner');

describe('software-build-intent', () => {
  test('website / app / software prompts classify as software, not Word', () => {
    const positives = [
      'créame una web de ventas',
      'crea una web de ventas',
      'creame un sitio web de ventas',
      'hazme una landing de ventas',
      'quiero una pagina web de ventas',
      'desarrolla una app de ventas',
      'necesito un software de ventas',
      'crea un ecommerce',
      'construye una tienda online',
      'crea una pagina de ventas',
    ];
    for (const prompt of positives) {
      assert.equal(isSoftwareBuildRequest(prompt), true, prompt);
      assert.equal(isExplicitDocumentRequest(prompt), false, prompt);
    }
  });

  test('what recommends is built, and advice about a program is an answer', () => {
    const built = [
      'Create a movie recommendation app',
      'Crea una app de recomendaciones de películas',
      'Crea una app que recomiende libros',
      'Crea una app de recetas y recomiéndame un nombre',
      'quiero una app que me recomiende películas',
      'quiero una web con alternativas de viaje',
    ];
    const answered = [
      'necesito un software para editar video, ¿cuál me recomiendas?',
      'recomiéndame una app para editar fotos',
      'quiero una app para correr, ¿qué alternativas hay?',
      'quiero crear una app, ¿cuál me recomiendas para hacerla?',
      'necesito una app para editar videos, recomiéndame una',
      'I need an app to edit video, which one do you recommend?',
      'I want to build an app, which framework do you recommend?',
    ];
    for (const prompt of built) assert.equal(readCodingRequest(prompt).kind, 'create', prompt);
    for (const prompt of answered) assert.equal(readCodingRequest(prompt).active, false, prompt);
  });

  test('true document asks stay documents', () => {
    const docs = [
      'rédactame un informe de ventas en Word',
      'redactame un informe de ventas en Word',
      'hazme un PDF de propuesta',
      'genera un Excel con las ventas',
      'crea un documento Word vacío',
    ];
    for (const prompt of docs) {
      assert.equal(isExplicitDocumentRequest(prompt), true, prompt);
      assert.equal(isSoftwareBuildRequest(prompt), false, prompt);
    }
  });

  test('datos / copy de ventas do not force coding', () => {
    assert.equal(isCopyOrDataAsk('datos de ventas'), true);
    assert.equal(isSoftwareBuildRequest('datos de ventas'), false);
    assert.equal(isSoftwareBuildRequest('analiza datos de ventas de 2025'), false);
    assert.equal(isSoftwareBuildRequest('copy de ventas para el brochure'), false);
    assert.equal(isSoftwareBuildRequest('dame las cifras de ventas'), false);
    assert.equal(
      isSoftwareBuildRequest('crea un diagrama ER en Mermaid para un e-commerce con usuarios, pedidos y pagos'),
      false,
    );
  });

  test('a script, an API or an app in another language is code: no page can be it', () => {
    const code = [
      'haz un script en Python que renombre mis archivos', 'crea un script que haga una copia de seguridad en bash', 'necesito un script de SQL para crear la tabla de clientes',
      'crea un programa en Java que sume dos números', 'haz un programa que calcule el IMC', 'Necesito que me hagas una API REST en Node', 'crea un servidor en Node que diga hola',
      'crea un bot de Telegram en Python', 'crea un chatbot para mi web', 'crea un plugin de WordPress para mostrar horarios', 'crea un backend para mi app',
      'hazme un componente en React para un botón', 'crea una función en JavaScript que valide un DNI', 'crea un archivo main.py que imprima hola',
      'crea un módulo en TypeScript para fechas', 'crea una librería en TypeScript', 'crea un endpoint en Express', 'crea un microservicio de pagos', 'crea un algoritmo en JavaScript que ordene una lista',
      'create a function in JavaScript that sorts a list', 'create a component in React', 'create a module in TypeScript', 'create a library in TypeScript', 'create a server in Node', 'create a program in JavaScript',
      'haz una app móvil en Flutter para tomar notas', 'haz una app de notas en Kotlin', 'hazme un juego de la serpiente en Python', 'Build a snake game in Python',
      'crea una app en C++', 'crea una app de notas con C#', 'haz una app en React Native', 'crea una app en Visual Basic',
      'quiero una página web en PHP con MySQL', 'crea una web en Django', 'crea una tienda online en Laravel', 'crea una página usando Flask', 'create a website using Django', 'crea una app para iPhone en Swift',
      'crea una web utilizando Laravel', 'create an app with Django', ...['FastAPI', 'Rust', 'Golang', 'Java', 'Ruby'].map((language) => `crea una app en ${language}`),
    ];
    const pages = [
      'crea una página web para mi cafetería', 'hazme una mini app de conversión de temperaturas', 'quiero una app de notas', 'necesito un software de ventas', 'crea un ecommerce',
      'crea una app en React para una lista de tareas', 'haz un juego en JavaScript', 'landing en React con Tailwind', 'crea index.html con un formulario',
      'crea una app web de notas con servidor en Node', 'crea una app con frontend, backend y login', 'hazme una web con una API de productos',
      // Only about the language.
      'crea una web para mi curso de Python', 'hazme una landing para mis clases de programación en Java', 'crea una página para vender cursos en Python', 'crea una web sobre cómo programar en Python',
      'crea un juego para aprender a programar en Python', 'crea una app para practicar ejercicios en Java', 'hazme una app para mi curso en Python',
      'crea una web de ofertas de trabajo en Python', 'crea una landing para mi consultora en Java',
    ];
    assert.deepEqual([...code, ...pages].filter((prompt) => !isSoftwareBuildRequest(prompt)), []);
    assert.deepEqual(code.filter((prompt) => !isCodeOnlyRequest(prompt)), []);
    assert.deepEqual(pages.filter(isCodeOnlyRequest), []);
    assert.deepEqual(['explícame qué es una API', 'corrige este script en Python', 'no quiero que crees una API'].filter(isCodeOnlyRequest), []);
  });

  test('a mini app is a page that opens in the chat, also with Coding open: a project only with a stack', () => {
    const noProject = { coding: true };
    const files = [{ id: 'f1', name: 'ventas.xlsx' }];
    const luis = require('./fixtures/long-requests.json').find(({ name }) => name === 'a mini app').prompt;
    for (const name of ['miniapp', 'mini app', 'mini-app', 'mini aplicación', 'miniaplicación']) {
      for (const prompt of [luis.replace('miniapp', name), `hazme una ${name} de conversión de temperaturas`, `create a ${name} that converts temperatures`]) {
        assert.equal(isSoftwareBuildRequest(prompt) && !isCodeOnlyRequest(prompt), true, prompt);
        assert.equal(readCodingRequest(prompt, noProject).kind, null, prompt);
      }
      assert.equal(readCodingRequest(`crea una ${name} con backend y login`, noProject).kind, 'create');
      // It is software all the same: the document agent leaves alone the one that is made of a document.
      const text = `crea una ${name} con los datos de este Excel`;
      assert.deepEqual([shouldRunAgentRunner({ files, text }), isRunnerOnlyDocumentTurn(text)], [false, false], text);
    }
    assert.equal(shouldRunAgentRunner({ files, text: 'añade un gráfico de ventas a la app' }), false);
    // One inside something bigger is a part of it, one that exists is code to look at, and in a project everything is about the project.
    assert.equal(readCodingRequest('crea una web para mi hotel con una mini app de reservas', noProject).kind, 'create');
    assert.equal(readCodingRequest('arregla mi mini app:\n```html\n<button>Ver</button>\n```', noProject).kind, 'edit');
    assert.equal(readCodingRequest('crea una mini app de reservas', { coding: true, hasWorkspace: true }).kind, 'create');
  });

  test('blocks Office create_document on software builds', () => {
    assert.equal(shouldBlockOfficeCreateDocument('Web_de_ventas.docx', 'créame una web de ventas'), true);
    assert.equal(shouldBlockOfficeCreateDocument('index.html', 'créame una web de ventas'), false);
    assert.equal(shouldBlockOfficeCreateDocument('informe.docx', 'rédactame un informe de ventas en Word'), false);
    assert.equal(E_SOFTWARE_CODE, 'E_SOFTWARE_CODE');
  });
});

describe('document policy stay on the code plane', () => {
  test('document policy does not auto-Word a website ask', () => {
    const policy = buildDocumentDeliveryPolicy({
      goal: 'créame una web de ventas',
    });
    assert.equal(policy.mode, 'chat_only');
    assert.equal(policy.autoGenerate, false);
  });

  test('Word / PDF sales documents still require Office files', () => {
    const pdfPolicy = buildDocumentDeliveryPolicy({
      goal: 'hazme un PDF de propuesta',
    });
    assert.equal(pdfPolicy.mode, 'doc_required');
    assert.equal(pdfPolicy.format, 'pdf');

    const wordPolicy = buildDocumentDeliveryPolicy({
      goal: 'rédactame un informe de ventas en Word',
    });
    assert.equal(wordPolicy.mode, 'doc_required');
    assert.equal(wordPolicy.format, 'docx');
  });
});
