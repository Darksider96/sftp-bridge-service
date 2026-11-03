const { test } = require('node:test');
const assert = require('node:assert/strict');
const Papa = require('papaparse');
const { normalizeMailing, extractDddTelefone, detectIdColumn, detectPhonePairs, parseMailingCsv, headerHasToken } = require('./mailingNormalizer');

test('extractDddTelefone: DDD e telefone em colunas separadas', () => {
  assert.deepEqual(extractDddTelefone('11', '999998888'), { ddd: '11', telefone: '999998888' });
});

test('extractDddTelefone: DDD chumbado no telefone (11 dígitos)', () => {
  assert.deepEqual(extractDddTelefone('', '11999998888'), { ddd: '11', telefone: '999998888' });
});

test('extractDddTelefone: DDD chumbado no telefone (10 dígitos, fixo)', () => {
  assert.deepEqual(extractDddTelefone('', '1133334444'), { ddd: '11', telefone: '33334444' });
});

test('extractDddTelefone: remove código do país 55', () => {
  assert.deepEqual(extractDddTelefone('', '5511999998888'), { ddd: '11', telefone: '999998888' });
});

test('extractDddTelefone: remove prefixo de tronco 0', () => {
  assert.deepEqual(extractDddTelefone('', '011999998888'), { ddd: '11', telefone: '999998888' });
});

test('extractDddTelefone: DDD inválido é rejeitado', () => {
  assert.equal(extractDddTelefone('00', '999998888'), null);
  assert.equal(extractDddTelefone('', '00999998888'), null);
});

test('extractDddTelefone: telefone com todos dígitos iguais é rejeitado', () => {
  assert.equal(extractDddTelefone('11', '999999999'), null);
});

test('extractDddTelefone: telefone vazio é rejeitado', () => {
  assert.equal(extractDddTelefone('11', ''), null);
  assert.equal(extractDddTelefone('', ''), null);
});

test('detectIdColumn: prioriza CPF quando presente', () => {
  assert.equal(detectIdColumn(['Nome', 'CPF', 'Telefone']), 'CPF');
});

test('detectIdColumn: usa primeira coluna como fallback', () => {
  assert.equal(detectIdColumn(['Codigo Interno', 'Telefone']), 'Codigo Interno');
});

test('detectIdColumn: coluna "idade" nao e confundida com o candidato "id" (substring solta)', () => {
  // Bug latente da mesma classe do que quebrou applyFinazRule (2026-08-27):
  // "idade" comeca com "id" e o candidato 'id' de ID_COLUMN_CANDIDATES batia
  // por startsWith. Sem nenhum candidato de verdade (cpf/cnpj/matricula/
  // contrato/codigo/cliente) no arquivo, "idade" seria escolhida como
  // identificador do cliente por engano. headerHasToken agora exige token
  // EXATO pra "id" (ver EXACT_MATCH_ONLY_KEYWORDS), entao cai no fallback
  // correto (primeira coluna).
  assert.equal(detectIdColumn(['nome', 'idade', 'telefone']), 'nome');
});

test('headerHasToken: "id" exige token EXATO, nao serve so como prefixo', () => {
  assert.equal(headerHasToken('idade', 'id'), false);
  assert.equal(headerHasToken('identidade', 'id'), false);
  assert.equal(headerHasToken('ID', 'id'), true);
  assert.equal(headerHasToken('Id_Cliente', 'id'), true);
});

test('detectPhonePairs: pareia por sufixo numérico', () => {
  const pairs = detectPhonePairs(['CPF', 'DDD 1', 'Telefone 1', 'DDD 2', 'Telefone 2'], 'CPF');
  assert.deepEqual(pairs, [
    { ddd: 'DDD 1', tel: 'Telefone 1' },
    { ddd: 'DDD 2', tel: 'Telefone 2' },
  ]);
});

test('detectPhonePairs: telefone sem DDD pareado ainda entra na lista (DDD embutido)', () => {
  const pairs = detectPhonePairs(['CPF', 'Celular', 'Tel Residencial'], 'CPF');
  assert.deepEqual(pairs, [
    { ddd: null, tel: 'Celular' },
    { ddd: null, tel: 'Tel Residencial' },
  ]);
});

test('detectPhonePairs: DDD numerado pela posição da coluna vale para o telefone à direita', () => {
  // Caso real (2026-11-03): FONE com DDD junto, depois DDD2+FONE3 e DDD4+FONE5.
  const headers = ['nu-cpf', 'nome ben', 'FONE', 'DDD2', 'FONE3', 'DDD4', 'FONE5', 'nu-nb'];
  const rows = [
    { 'nu-cpf': '1', 'nome ben': 'Ana', FONE: '83987654321', DDD2: '82', FONE3: '987000001', DDD4: '82', FONE5: '997000001', 'nu-nb': '2450000000' },
    { 'nu-cpf': '2', 'nome ben': 'Bia', FONE: '83987654322', DDD2: '0', FONE3: '0', DDD4: '0', FONE5: '0', 'nu-nb': '2450000001' },
  ];
  const esperado = [
    { ddd: null, tel: 'FONE' },
    { ddd: 'DDD2', tel: 'FONE3' },
    { ddd: 'DDD4', tel: 'FONE5' },
  ];
  assert.deepEqual(detectPhonePairs(headers, 'nu-cpf'), esperado);
  assert.deepEqual(detectPhonePairs(headers, '', rows), esperado);
});

test('normalizeMailing: caso simples, um telefone por cliente', () => {
  const rows = [
    { CPF: '11111111111', DDD: '11', Telefone: '999998888' },
    { CPF: '22222222222', DDD: '21', Telefone: '988887777' },
  ];
  const { rows: out, report } = normalizeMailing(rows);
  assert.deepEqual(out, [
    { id: '11111111111', ddd: '11', telefone: '999998888' },
    { id: '22222222222', ddd: '21', telefone: '988887777' },
  ]);
  assert.equal(report.phonesExtracted, 2);
  assert.equal(report.rowsWithoutPhone, 0);
});

test('normalizeMailing: DDD chumbado no telefone, sem coluna DDD', () => {
  const rows = [{ CPF: '11111111111', Telefone: '11999998888' }];
  const { rows: out } = normalizeMailing(rows);
  assert.deepEqual(out, [{ id: '11111111111', ddd: '11', telefone: '999998888' }]);
});

test('normalizeMailing: mais de um telefone por cliente vira uma linha por telefone', () => {
  const rows = [
    { CPF: '11111111111', Celular: '11999998888', 'Tel Residencial': '1133334444' },
  ];
  const { rows: out, report } = normalizeMailing(rows);
  assert.deepEqual(out, [
    { id: '11111111111', ddd: '11', telefone: '999998888' },
    { id: '11111111111', ddd: '11', telefone: '33334444' },
  ]);
  assert.equal(report.phonesExtracted, 2);
  assert.equal(report.rowsWithPhone, 1);
});

test('normalizeMailing: telefone duplicado na mesma linha não repete', () => {
  const rows = [
    { CPF: '11111111111', Celular: '11999998888', Celular2: '11999998888' },
  ];
  const { rows: out, report } = normalizeMailing(rows);
  assert.equal(out.length, 1);
  assert.equal(report.phonesExtracted, 1);
});

test('normalizeMailing: dedupeAcrossFile descarta telefone repetido entre clientes diferentes', () => {
  const rows = [
    { CPF: '11111111111', Telefone: '11999998888' },
    { CPF: '22222222222', Telefone: '11999998888' },
  ];
  const { rows: out, report } = normalizeMailing(rows, { dedupeAcrossFile: true });
  assert.equal(out.length, 1);
  assert.equal(report.duplicatesSkipped, 1);
});

test('normalizeMailing: linha sem telefone válido é contabilizada mas não gera saída', () => {
  const rows = [
    { CPF: '11111111111', Telefone: '123' },
    { CPF: '22222222222', Telefone: '11999998888' },
  ];
  const { rows: out, report } = normalizeMailing(rows);
  assert.equal(out.length, 1);
  assert.equal(report.rowsWithoutPhone, 1);
  assert.equal(report.invalidSkipped, 1);
});

test('normalizeMailing: array vazio retorna vazio sem lançar erro', () => {
  const { rows: out, report } = normalizeMailing([]);
  assert.deepEqual(out, []);
  assert.equal(report.totalRows, 0);
});

test('normalizeMailing: sem nenhuma coluna de telefone lança erro', () => {
  assert.throws(() => normalizeMailing([{ CPF: '111', Nome: 'Fulano' }]), /Nenhuma coluna de telefone/);
});

test('normalizeMailing: respeita idColumn explícito', () => {
  const rows = [{ Matricula: 'A1', CPF: '11111111111', Telefone: '11999998888' }];
  const { rows: out } = normalizeMailing(rows, { idColumn: 'Matricula' });
  assert.equal(out[0].id, 'A1');
});

test('extractDddTelefone: celular de 9 dígitos precisa começar com 9', () => {
  assert.equal(extractDddTelefone('11', '811687681'), null);
  assert.deepEqual(extractDddTelefone('11', '911687681'), { ddd: '11', telefone: '911687681' });
});

test('extractDddTelefone: fixo de 8 dígitos não pode começar com 0 ou 1', () => {
  assert.equal(extractDddTelefone('11', '01687681'), null);
  assert.equal(extractDddTelefone('11', '11687681'), null);
  assert.deepEqual(extractDddTelefone('11', '21687681'), { ddd: '11', telefone: '21687681' });
});

test('extractDddTelefone: coluna de ID de 11 dígitos não é confundida com telefone chumbado', () => {
  // Mesmo formato/tamanho de um celular com DDD embutido, mas o "resto" começa
  // com 0 (não é 9), então não deve validar como telefone.
  assert.equal(extractDddTelefone('', '15011687681'), null);
});

// Layouts reais de clientes (dados fabricados, mesma estrutura) — regressão
// para os formatos observados em produção.
function parseSemicolon(csv) {
  return Papa.parse(csv, { header: true, delimiter: ';', skipEmptyLines: true }).data;
}

test('layout real: identificador;nome;telefone1;telefone2 (DDD chumbado, sem coluna DDD)', () => {
  const rows = parseSemicolon(
    'identificador;nome;telefone1;telefone2\n' +
    '10000001;FULANO DA SILVA;69912340001;69984380002\n' +
    '10000002;CICLANA SOUZA;96912340003;47999510004'
  );
  const { rows: out, report } = normalizeMailing(rows);
  assert.deepEqual(out, [
    { id: '10000001', ddd: '69', telefone: '912340001' },
    { id: '10000001', ddd: '69', telefone: '984380002' },
    { id: '10000002', ddd: '96', telefone: '912340003' },
    { id: '10000002', ddd: '47', telefone: '999510004' },
  ]);
  assert.equal(report.invalidSkipped, 0);
});

test('layout real: telefone2 em branco não conta como inválido', () => {
  const rows = parseSemicolon(
    'identificador;nome;telefone1;telefone2\n' +
    '20000001;BELTRANO ALVES;61981080001;'
  );
  const { rows: out, report } = normalizeMailing(rows);
  assert.deepEqual(out, [{ id: '20000001', ddd: '61', telefone: '981080001' }]);
  assert.equal(report.invalidSkipped, 0);
  assert.equal(report.rowsWithoutPhone, 0);
});

test('layout real: cabeçalhos duplicados ddd;tel;ddd;tel;ddd;tel + colunas extras não-telefone', () => {
  const rows = parseSemicolon(
    'cpf;nome;ddd;tel;ddd;tel;ddd;tel;esp;dt-nasc;idade;vl-atual-benef;margem_dip;margem_rmc;total;ddb\n' +
    '30000000001;FULANO DE TAL;17;991110001;17;981110002;17;971110003;1;01/01/1970;50;1000,00;100,00;200,00;300,00'
  );
  // Confirma que o Papa realmente renomeia os duplicados (ddd, ddd_1, ddd_2 / tel, tel_1, tel_2) —
  // é essa renomeação que o pareamento por sufixo numérico depende.
  assert.deepEqual(Object.keys(rows[0]).filter((h) => h.startsWith('ddd') || h.startsWith('tel')), [
    'ddd', 'tel', 'ddd_1', 'tel_1', 'ddd_2', 'tel_2',
  ]);

  const { rows: out, report } = normalizeMailing(rows);
  assert.deepEqual(out, [
    { id: '30000000001', ddd: '17', telefone: '991110001' },
    { id: '30000000001', ddd: '17', telefone: '981110002' },
    { id: '30000000001', ddd: '17', telefone: '971110003' },
  ]);
  assert.equal(report.invalidSkipped, 0);
  // Nenhuma coluna extra (esp, dt-nasc, idade, margem_*, total, ddb) deve ser
  // confundida com telefone — "total" e "ddb" quase colidem com "tel"/"ddd".
  assert.equal(report.phonesExtracted, 3);
});

test('layout real: colunas de parcela ("Valor_Parcela", "Parcelas_Paga"/"Restante") nao sao confundidas com telefone', () => {
  // Bug real em producao (2026-08-25): "Valor_Parcela" e "Parcelas_Paga"/
  // "Parcelas_Restante" contem a substring "cel" no meio da palavra
  // ("par-CEL-a") -- a checagem antiga por substring solta tratava essas
  // colunas (dado de parcela do emprestimo, nada a ver com telefone) como
  // telefone excedente e apagava elas do arquivo final do cliente.
  const rows = parseSemicolon(
    'CPF;Nome;DDD;Telefone;Contrato;Prazo;Valor_Parcela;Taxa;Parcelas_Paga;Parcelas_Restante;UF\n' +
    '11111111111;FULANO;17;991110001;CTR001;96;1331.76;2.03;11;82;MG'
  );
  const pairs = detectPhonePairs(Object.keys(rows[0]), detectIdColumn(Object.keys(rows[0])));
  assert.deepEqual(pairs, [{ ddd: 'DDD', tel: 'Telefone' }]);

  const { rows: out, report } = normalizeMailing(rows);
  assert.deepEqual(out, [{ id: '11111111111', ddd: '17', telefone: '991110001' }]);
  assert.equal(report.phonesExtracted, 1);
});

test('layout real: TELEFONE1..5 sem coluna DDD, identificador é CODIGO (não NOME)', () => {
  const rows = parseSemicolon(
    'TELEFONE1;TELEFONE2;TELEFONE3;TELEFONE4;TELEFONE5;NOME;CODIGO\n' +
    '31912340001;31982600002;;;;FULANO DA SILVA;COD-AAA111\n' +
    '19984350003;;;;;CICLANA SOUZA;COD-BBB222\n' +
    '15997680004;15996410005;;;;BELTRANO ALVES;COD-CCC333'
  );
  const { rows: out, report } = normalizeMailing(rows);
  assert.deepEqual(out, [
    { id: 'COD-AAA111', ddd: '31', telefone: '912340001' },
    { id: 'COD-AAA111', ddd: '31', telefone: '982600002' },
    { id: 'COD-BBB222', ddd: '19', telefone: '984350003' },
    { id: 'COD-CCC333', ddd: '15', telefone: '997680004' },
    { id: 'COD-CCC333', ddd: '15', telefone: '996410005' },
  ]);
  assert.equal(report.invalidSkipped, 0);
});

test('layout real "finaz": CSV sem nenhuma linha de cabeçalho, id;nome;5 telefones', () => {
  const csv = [
    '30000000001;FULANO DA SILVA;41912340001;;;;',
    '30000000002;CICLANA SOUZA;11974950002;11956740003;;;',
    '30000000003;BELTRANO ALVES;11972620004;11980890005;;;',
    '30000000004;FULANA PEREIRA;11953950006;11995620007;;;',
  ].join('\n');

  const rows = parseMailingCsv(csv);
  // A primeira linha (dado de verdade) não pode ter sido perdida como se fosse cabeçalho.
  assert.equal(rows.length, 4);
  assert.equal(rows[0].ID, '30000000001');
  // Nomes sintéticos precisam ser "de gente" (ID/NOME/TELEFONE_N), não
  // rótulo interno tipo "campo_1" — esse mesmo objeto acaba virando o
  // cabeçalho do arquivo final que vai pro discador.
  assert.equal(rows[0].NOME, 'FULANO DA SILVA');
  assert.equal(rows[0].TELEFONE1, '41912340001');
  assert.equal('campo_2' in rows[0], false);

  const { rows: out, report } = normalizeMailing(rows);
  assert.deepEqual(out, [
    { id: '30000000001', ddd: '41', telefone: '912340001' },
    { id: '30000000002', ddd: '11', telefone: '974950002' },
    { id: '30000000002', ddd: '11', telefone: '956740003' },
    { id: '30000000003', ddd: '11', telefone: '972620004' },
    { id: '30000000003', ddd: '11', telefone: '980890005' },
    { id: '30000000004', ddd: '11', telefone: '953950006' },
    { id: '30000000004', ddd: '11', telefone: '995620007' },
  ]);
  assert.equal(report.invalidSkipped, 0);
});

test('layout real "finaz": nomes com "id"/"cel"/"tel" no meio da palavra nao viram falso cabecalho', () => {
  // Bug real encontrado em producao (2026-08-18), com arquivo real do
  // cliente: "MARIA APARECIDA..." contem a substring "id" (candidato de
  // coluna ID), "MARCELO"/"CASTELO" contem "cel"/"tel" — a comparacao por
  // substring solta fazia looksLikeRealHeader() achar que a primeira LINHA
  // DE DADO era cabecalho, e o arquivo inteiro falhava ("nenhuma coluna de
  // telefone encontrada").
  const csv = [
    '15022733086;MARIA APARECIDA R RAMPASO;11972999640;11997571519;;',
    '15022732900;MARCELO CASTELO BRANCO;31988646357;;;',
  ].join('\n');

  const rows = parseMailingCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].ID, '15022733086');
  assert.equal(rows[0].NOME, 'MARIA APARECIDA R RAMPASO');
  assert.equal(rows[0].TELEFONE1, '11972999640');
  assert.equal(rows[0].TELEFONE2, '11997571519');
  // TELEFONE1..5 sempre existem, mesmo esse lote so usando 2 -- cabecalho
  // fica igual entre arquivos desse cliente, mesmo variando quantos
  // telefones cada lote usa (Henrique - Venditore, 2026-08-18).
  assert.equal(rows[0].TELEFONE3, '');
  assert.equal(rows[0].TELEFONE4, '');
  assert.equal(rows[0].TELEFONE5, '');
  assert.deepEqual(Object.keys(rows[0]), ['ID', 'NOME', 'TELEFONE1', 'TELEFONE2', 'TELEFONE3', 'TELEFONE4', 'TELEFONE5']);

  const { rows: out } = normalizeMailing(rows);
  assert.deepEqual(out, [
    { id: '15022733086', ddd: '11', telefone: '972999640' },
    { id: '15022733086', ddd: '11', telefone: '997571519' },
    { id: '15022732900', ddd: '31', telefone: '988646357' },
  ]);
});

test('layout real: coluna "dddtel" com DDD+celular grudados no mesmo campo', () => {
  // Bug real em produção (2026-08-26): cabeçalho "dddtel" virava um token só
  // que batia com "ddd" por startsWith, a coluna era classificada só como DDD
  // e sumia do pareamento de telefone -- normalizeMailing lançava "Nenhuma
  // coluna de telefone/DDD encontrada" e o envio inteiro falhava.
  const rows = parseSemicolon(
    'cpf;nome;dddtel;nu-nb;esp;dt-nasc;idade;vl-atual-benef;margem_dip;margem_rmc;total\n' +
    '97917451534;LUCIANA LOPES DE ARAUJO;74999623179;2431732430;41;08/04/1971;55;648,40;81,05;;2593,60'
  );
  const pairs = detectPhonePairs(Object.keys(rows[0]), detectIdColumn(Object.keys(rows[0])));
  assert.deepEqual(pairs, [{ ddd: null, tel: 'dddtel' }]);

  const { rows: out, report } = normalizeMailing(rows);
  assert.deepEqual(out, [{ id: '97917451534', ddd: '74', telefone: '999623179' }]);
  assert.equal(report.invalidSkipped, 0);
});

test('parseMailingCsv: arquivo com cabeçalho de verdade continua sendo lido como cabeçalho', () => {
  const csv = 'CPF;Nome;Telefone\n11111111111;Fulano;11999998888';
  const rows = parseMailingCsv(csv);
  assert.deepEqual(rows, [{ CPF: '11111111111', Nome: 'Fulano', Telefone: '11999998888' }]);
});

// ---------------------------------------------------------------------------
// Qualquer cabeçalho: a coluna de telefone é achada pelo nome ou pelo conteúdo
// (caso real: ME7, mailing "26K", 2026-10-30)
// ---------------------------------------------------------------------------

const lerArquivo = (texto) => normalizeMailing(parseMailingCsv(texto)).rows.map((r) => `${r.ddd}${r.telefone}`);
const CEL_1 = '11987654321';
const CEL_2 = '21987654322';

test('cabeçalho: nomes de telefone fora da lista antiga são reconhecidos', () => {
  for (const coluna of ['NUMERO', 'Número', 'WHATSAPP', 'Whats', 'WPP', 'ZAP', 'CONTATO', 'PHONE', 'MOBILE', 'MOVEL', 'NRO', 'LINHA']) {
    const arquivo = `CPF;NOME;${coluna}\n12345678901;Ana;${CEL_1}\n12345678902;Bia;${CEL_2}\n`;
    assert.deepEqual(lerArquivo(arquivo), [CEL_1, CEL_2], coluna);
  }
});

test('cabeçalho: telefone na primeira coluna, sem CPF ou ID, não é confundido com identificador', () => {
  assert.deepEqual(lerArquivo(`TELEFONE;NOME;CIDADE\n${CEL_1};Ana;SP\n${CEL_2};Bia;RJ\n`), [CEL_1, CEL_2]);
});

test('cabeçalho: nome com "cliente" na coluna de telefone não é confundido com identificador', () => {
  assert.deepEqual(lerArquivo(`NOME;TELEFONE CLIENTE;CIDADE\nAna;${CEL_1};SP\nBia;${CEL_2};RJ\n`), [CEL_1, CEL_2]);
});

test('cabeçalho: arquivo só com a coluna de telefone', () => {
  assert.deepEqual(lerArquivo(`TELEFONE\n${CEL_1}\n${CEL_2}\n`), [CEL_1, CEL_2]);
});

test('cabeçalho: DDD separado com coluna de número de outro nome', () => {
  assert.deepEqual(lerArquivo('CPF;NOME;DDD;NUMERO\n12345678901;Ana;11;987654321\n12345678902;Bia;21;987654322\n'), [CEL_1, CEL_2]);
  assert.deepEqual(lerArquivo('CPF;COD_AREA;LINHA\n12345678901;11;987654321\n12345678902;21;987654322\n'), [CEL_1, CEL_2]);
});

test('cabeçalho: nomes sem nenhuma pista, telefone achado pelo conteúdo', () => {
  assert.deepEqual(lerArquivo(`COLUNA1;COLUNA2;COLUNA3\nAna;SP;${CEL_1}\nBia;RJ;${CEL_2}\n`), [CEL_1, CEL_2]);
});

test('cabeçalho: sem pista no nome, DDD e telefone em colunas vizinhas são pareados pelo conteúdo', () => {
  assert.deepEqual(lerArquivo('A;B;C\nAna;11;987654321\nBia;21;987654322\n'), [CEL_1, CEL_2]);
});

test('cabeçalho: coluna de idade antes do telefone não é tratada como DDD', () => {
  assert.deepEqual(lerArquivo(`NOME;IDADE;CAMPO\nAna;65;${CEL_1}\nBia;71;${CEL_2}\n`), [CEL_1, CEL_2]);
});

test('cabeçalho: número de benefício (parece telefone fixo) não ganha do telefone de verdade', () => {
  const arquivo = `CPF;NB;NUMERO\n12345678901;1871234567;${CEL_1}\n12345678902;1871234568;${CEL_2}\n`;
  assert.deepEqual(lerArquivo(arquivo), [CEL_1, CEL_2]);
  const semPista = `A;B;C\nAna;1871234567;${CEL_1}\nBia;1871234568;${CEL_2}\n`;
  assert.deepEqual(lerArquivo(semPista), [CEL_1, CEL_2]);
});

test('cabeçalho: "numero" no nome de coluna de benefício não vira telefone', () => {
  const arquivo = `CPF;NUMERO_BENEFICIO;NUMERO
12345678901;1871234567;${CEL_1}
12345678902;1871234568;${CEL_2}
`;
  assert.deepEqual(lerArquivo(arquivo), [CEL_1, CEL_2]);
});

test('cabeçalho: número do endereço não é confundido com telefone', () => {
  const arquivo = `NOME;ENDERECO;NUMERO;BAIRRO;CELULAR\nAna;Rua A;120;Centro;${CEL_1}\nBia;Rua B;45;Vila;${CEL_2}\n`;
  assert.deepEqual(lerArquivo(arquivo), [CEL_1, CEL_2]);
});

test('cabeçalho: coluna com nome parecido e sem telefone é ignorada', () => {
  assert.deepEqual(lerArquivo(`CPF;TELEMARKETING;TELEFONE\n12345678901;S;${CEL_1}\n12345678902;N;${CEL_2}\n`), [CEL_1, CEL_2]);
});

test('cabeçalho: primeira coluna de telefone vazia, usa a primeira preenchida', () => {
  assert.deepEqual(lerArquivo(`CPF;TEL1;TEL2\n12345678901;;${CEL_1}\n12345678902;;${CEL_2}\n`), [CEL_1, CEL_2]);
});

test('cabeçalho: várias colunas de telefone sem pista no nome, vale a mais à esquerda', () => {
  const rows = parseMailingCsv(`A;B;C\nAna;${CEL_1};${CEL_2}\nBia;${CEL_2};${CEL_1}\n`);
  const pairs = detectPhonePairs(Object.keys(rows[0]), '', rows);
  assert.deepEqual(pairs.map((p) => p.tel), ['B', 'C']);
});

test('cabeçalho: palavras novas não fazem dado virar cabeçalho, e cabeçalho sem palavra conhecida não vira dado', () => {
  const semCabecalho = parseMailingCsv(`123;MARIA APARECIDA;${CEL_1}\n124;JOSE;${CEL_2}\n`);
  assert.equal(semCabecalho.length, 2);
  const comCabecalho = parseMailingCsv(`PESSOA;NUMERO;CIDADE\nAna;${CEL_1};SP\n`);
  assert.deepEqual(comCabecalho, [{ PESSOA: 'Ana', NUMERO: CEL_1, CIDADE: 'SP' }]);
});

test('cabeçalho: arquivo sem nenhum telefone continua dando erro claro', () => {
  assert.throws(
    () => normalizeMailing(parseMailingCsv('CPF;NOME;CIDADE\n12345678901;Ana;SP\n12345678902;Bia;RJ\n')),
    /Nenhuma coluna de telefone\/DDD encontrada/
  );
});

test('cabeçalho: CPF nunca é usado como telefone, mesmo parecendo', () => {
  assert.throws(
    () => normalizeMailing(parseMailingCsv('CPF;NOME\n11987654321;Ana\n21987654322;Bia\n')),
    /Nenhuma coluna de telefone\/DDD encontrada/
  );
});
