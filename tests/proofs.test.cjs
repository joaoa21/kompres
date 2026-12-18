// Testes dos comprovantes do Lattes (public/js/proofs.js), sem navegador:  node tests/proofs.test.cjs
const fs = require('fs');
const vm = require('vm');
const assert = require('node:assert/strict');

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('public/js/proofs.js', 'utf8'), sandbox);
const { guessGroup, titleFrom, plan } = sandbox.KompresProofs;

const kinds = {
  'Diploma_graduação.pdf': 'formacao', 'historico-escolar.pdf': 'formacao', 'Artigo revista.pdf': 'producao',
  'certificado_congresso_2024.pdf': 'eventos', 'minicurso-python.jpg': 'cursos', 'declaração monitoria.pdf': 'atuacao', 'IMG_2031.jpg': 'outros',
};
for (const [name, kind] of Object.entries(kinds)) assert.equal(guessGroup(name), kind, name);
assert.equal(titleFrom('certificado_congresso-2024.pdf'), 'Certificado congresso 2024');
assert.equal(titleFrom('.pdf'), 'Comprovante');

const item = (title) => ({ title });
const groups = [{ name: 'A', items: [item('a'), item('b')] }, { name: 'Vazio', items: [] }, { name: ' ', items: [item('')] }];
const numbers = (mode) => JSON.stringify(plan(groups, mode).map((group) => [group.name, ...group.items.map((entry) => entry.number)]));
assert.equal(numbers('sequence'), '[["A","1","2"],["Grupo 2","3"]]');
assert.equal(numbers('group'), '[["A","1.1","1.2"],["Grupo 2","2.1"]]');
assert.equal(plan(groups, 'group')[1].items[0].title, 'Comprovante');
console.log('proofs.test: tudo certo.');
