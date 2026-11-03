// Porta CommonJS de src/lib/centrifuge/mailingNormalizer.ts.
// Mesma lógica — mantenha as duas versões em sincronia se uma mudar.

const Papa = require('papaparse');

/**
 * Motor de Envio (padronização de mailing)
 *
 * Cada cliente manda a planilha no seu próprio padrão: nomes de coluna
 * diferentes, DDD às vezes numa coluna separada e às vezes "chumbado" junto
 * do telefone, e às vezes mais de um telefone por linha (Telefone1/Telefone2,
 * Celular/Residencial etc). Este módulo normaliza qualquer uma dessas
 * variações para o layout que a higienizadora espera: uma linha por telefone
 * válido, com ID do cliente, DDD e Telefone já separados e limpos.
 */

// DDDs válidos no Brasil (fonte: ANATEL). Usado para diferenciar um DDD real
// de dígitos que por coincidência caem numa faixa de tamanho válida.
const VALID_DDDS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19,
  21, 22, 24,
  27, 28,
  31, 32, 33, 34, 35, 37, 38,
  41, 42, 43, 44, 45, 46,
  47, 48, 49,
  51, 53, 54, 55,
  61,
  62, 64,
  63,
  65, 66,
  67,
  68,
  69,
  71, 73, 74, 75, 77,
  79,
  81, 87,
  82,
  83,
  84,
  85, 88,
  86, 89,
  91, 93, 94,
  92, 97,
  95,
  96,
  98, 99,
]);

const ID_COLUMN_CANDIDATES = ['cpf', 'cnpj', 'id', 'matricula', 'matrícula', 'contrato', 'codigo', 'código', 'cliente'];

function onlyDigits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function normalizeHeader(header) {
  return header.trim().toLowerCase();
}

// Palavras-chave curtas o bastante pra serem PREFIXO de uma palavra real do
// domínio sem nenhuma relação com o que estamos detectando — startsWith por
// token não basta pra elas, exigem o token INTEIRO igual. "id" é o caso
// conhecido: "idade", "identidade", "idoso", "ideal" começam com "id" mas
// não têm nada a ver com identificador de cliente (bug real em produção,
// 2026-08-27: coluna "idade" batendo como coluna de id). Qualquer keyword
// nova adicionada aos detectores abaixo (aqui ou em ID_COLUMN_CANDIDATES)
// deve passar por essa mesma pergunta antes de ser usada com startsWith:
// existe uma palavra comum de mailing/financeiro que começa com ela sem
// ser o que estamos procurando? Se sim, entra neste set.
const EXACT_MATCH_ONLY_KEYWORDS = new Set(['id', 'nb', 'rg', 'dt', 'doc', 'conta', 'area', 'área']);

// Compara por TOKEN (prefixo de uma palavra inteira do cabeçalho), não
// substring solta em qualquer posição — bug real em produção (2026-08-25):
// "Valor_Parcela"/"Parcelas_Paga"/"Parcelas_Restante" contêm "cel" no meio
// da palavra ("par-CEL-a"), e a checagem por substring solta fazia essas
// colunas (dados de parcela do empréstimo, nada a ver com telefone) serem
// tratadas como telefone e apagadas do arquivo final. startsWith por token
// ainda casa variações reais de cabeçalho ("Telefone1", "DDD 2", "Cel"),
// só não casa mais keyword no MEIO de uma palavra não relacionada. Pra
// keywords em EXACT_MATCH_ONLY_KEYWORDS, nem prefixo vale — token tem que
// ser exatamente a keyword.
function headerHasToken(header, keyword) {
  const tokens = normalizeHeader(header).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (EXACT_MATCH_ONLY_KEYWORDS.has(keyword)) {
    return tokens.some((t) => t === keyword);
  }
  return tokens.some((t) => t.startsWith(keyword));
}

// Detecta cabeçalho onde DDD e telefone vêm grudados num único campo, sem
// coluna separada (ex: "DDDTEL", "DDD_TEL", "Telefone_DDD") — headerHasToken
// sozinho não dá conta: nesse caso o cabeçalho vira um token só que bate com
// "ddd" por startsWith, a coluna é classificada só como DDD, e como não sobra
// nenhuma coluna de telefone o pareamento fica vazio. Bug real em produção
// (2026-08-26): coluna "dddtel" (DDD+celular grudados) fazia normalizeMailing
// não achar nenhuma coluna de telefone/DDD e o envio inteiro falhava.
function headerIsCombinedDddTel(header) {
  const compact = normalizeHeader(header).replace(/[^\p{L}\p{N}]/gu, '');
  return /ddd(tel|fone|cel)/.test(compact) || /(tel|fone|cel)ddd/.test(compact);
}

function isValidDdd(dddDigits) {
  if (dddDigits.length !== 2) return false;
  return VALID_DDDS.has(parseInt(dddDigits, 10));
}

// Telefone fixo tem 8 dígitos (começa em 2-9), celular tem 9 (começa
// sempre em 9 desde a migração da Anatel). Essas regras de primeiro dígito
// são o que evita confundir uma coluna de ID/matrícula (mesmo tamanho depois
// de combinar com um "DDD" de 2 dígitos) com telefone de verdade.
function isValidPhone(telDigits) {
  if (new Set(telDigits.split('')).size === 1) return false; // ex: 999999999
  if (telDigits.length === 9) return telDigits[0] === '9';
  if (telDigits.length === 8) return telDigits[0] >= '2' && telDigits[0] <= '9';
  return false;
}

// Remove código do país (55) e prefixo de tronco (0) quando presentes,
// deixando só DDD+telefone (10 ou 11 dígitos).
function stripCountryAndTrunk(digits) {
  let d = digits;
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
  if (d.length > 11 && d.startsWith('0')) d = d.slice(1);
  return d;
}

/** Extrai um trailing number de um nome de coluna, ex: "Telefone 2" -> 2. */
function trailingNumber(header) {
  const match = header.match(/(\d+)\s*$/);
  return match ? parseInt(match[1], 10) : null;
}

function detectIdColumn(headers, explicitIdColumn) {
  if (explicitIdColumn && headers.includes(explicitIdColumn)) return explicitIdColumn;

  for (const candidate of ID_COLUMN_CANDIDATES) {
    const exact = headers.find((h) => normalizeHeader(h) === candidate);
    if (exact) return exact;
  }
  for (const candidate of ID_COLUMN_CANDIDATES) {
    const partial = headers.find((h) => headerHasToken(h, candidate));
    if (partial) return partial;
  }
  return headers[0];
}

// Palavras que indicam telefone no nome da coluna. As fracas só valem quando
// nenhuma forte tem telefone de verdade: "numero" também é número do endereço
// e "contato" também é data de contato.
const PHONE_KEYWORDS = ['tel', 'cel', 'fone', 'phone', 'mobile', 'movel', 'móvel', 'whats', 'wpp', 'zap'];
const WEAK_PHONE_KEYWORDS = ['numero', 'número', 'num', 'nro', 'nº', 'contato', 'linha'];
const DDD_KEYWORDS = ['ddd', 'prefixo', 'area', 'área'];

// Colunas numéricas que podem se passar por telefone: número de benefício do
// INSS tem 10 dígitos e costuma cair na faixa de DDD + fixo.
const NON_PHONE_KEYWORDS = [
  'cpf', 'cnpj', 'rg', 'nb', 'beneficio', 'benefício', 'matricula', 'matrícula', 'contrato', 'codigo', 'código',
  'id', 'cep', 'conta', 'agencia', 'agência', 'banco', 'parcela', 'valor', 'saldo', 'salario', 'salário', 'margem',
  'data', 'dt', 'nascimento', 'idade', 'especie', 'espécie', 'proposta', 'protocolo', 'documento', 'doc',
];

// Só pelo conteúdo: maioria dos valores preenchidos precisa ser telefone válido
// (mesmo critério de looksLikePhoneColumn), e a coluna de DDD vizinha precisa
// ser quase toda de DDDs reais.
const MIN_PHONE_RATIO = 0.5;
const MIN_DDD_RATIO = 0.8;
// Abaixo disso a coluna é tratada como "não é celular": número de benefício
// passa por telefone fixo, mas quase nunca por celular.
const MIN_MOBILE_RATIO = 0.2;

function headerHasAny(header, keywords) {
  return keywords.some((keyword) => headerHasToken(header, keyword));
}

function pairPhonesByName(relevant, isPhoneHeader) {
  const combinedCols = new Set(relevant.filter((h) => headerIsCombinedDddTel(h)));
  const isDddHeader = (h) => !combinedCols.has(h) && headerHasAny(h, DDD_KEYWORDS);

  const dddCols = relevant.filter(isDddHeader);
  const telCols = relevant.filter((h) => combinedCols.has(h) || (!isDddHeader(h) && isPhoneHeader(h)));

  const dddBySuffix = new Map();
  const dddWithoutSuffix = [];
  for (const col of dddCols) {
    const n = trailingNumber(col);
    if (n !== null) dddBySuffix.set(n, col);
    else dddWithoutSuffix.push(col);
  }

  // DDD numerado sem telefone de mesmo número: numeração por posição da
  // coluna, não por telefone (caso real, 2026-11-03: FONE;DDD2;FONE3;DDD4;
  // FONE5). Esse DDD vale para o telefone logo à direita dele.
  const telSuffixes = new Set(telCols.map(trailingNumber).filter((n) => n !== null));
  const orphanDddLeftOf = (telCol) => {
    const left = relevant[relevant.indexOf(telCol) - 1];
    const n = left === undefined ? null : trailingNumber(left);
    return n !== null && !telSuffixes.has(n) && dddBySuffix.get(n) === left ? n : null;
  };

  const pairs = [];
  let unpaired = 0;
  for (const telCol of telCols) {
    // Campo com DDD+telefone grudados no mesmo cabeçalho: autocontido, não
    // pareia com nenhuma coluna de DDD separada.
    if (combinedCols.has(telCol)) {
      pairs.push({ ddd: null, tel: telCol });
      continue;
    }
    const n = trailingNumber(telCol);
    const orphan = orphanDddLeftOf(telCol);
    if (n !== null && dddBySuffix.has(n)) {
      pairs.push({ ddd: dddBySuffix.get(n), tel: telCol });
      dddBySuffix.delete(n);
    } else if (orphan !== null) {
      pairs.push({ ddd: dddBySuffix.get(orphan), tel: telCol });
      dddBySuffix.delete(orphan);
    } else {
      pairs.push({ ddd: dddWithoutSuffix[unpaired] || null, tel: telCol });
      if (dddWithoutSuffix[unpaired]) unpaired++;
    }
  }

  return pairs;
}

function pairStats(rows, pair) {
  let filled = 0;
  let valid = 0;
  let mobile = 0;
  for (const row of rows) {
    const rawTel = row[pair.tel] ?? '';
    if (!onlyDigits(rawTel)) continue;
    filled++;
    const extracted = extractDddTelefone(pair.ddd ? row[pair.ddd] ?? '' : '', rawTel);
    if (extracted) {
      valid++;
      if (extracted.telefone.length === 9) mobile++;
    }
  }
  return { valid, ratio: filled ? valid / filled : 0, mobileRatio: filled ? mobile / filled : 0 };
}

function dddColumnRatio(rows, header) {
  const values = rows.map((row) => onlyDigits(row[header])).filter(Boolean);
  if (!values.length) return 0;
  return values.filter((v) => isValidDdd(v)).length / values.length;
}

// Sem pista no nome: olha os valores. Mesmo arquivo, mesma resposta -- o
// retorno precisa achar a mesma coluna que o envio usou.
function detectPhonePairsByContent(headers, rows) {
  const candidates = [];
  headers.forEach((tel, index) => {
    if (headerHasAny(tel, NON_PHONE_KEYWORDS)) return;

    const left = headers[index - 1];
    const alone = pairStats(rows, { ddd: null, tel });
    const withDdd =
      left && dddColumnRatio(rows, left) >= MIN_DDD_RATIO ? pairStats(rows, { ddd: left, tel }) : null;

    if (withDdd && withDdd.ratio > alone.ratio) candidates.push({ ddd: left, tel, ...withDdd });
    else candidates.push({ ddd: null, tel, ...alone });
  });

  const phones = candidates.filter((c) => c.ratio >= MIN_PHONE_RATIO);
  const hasMobile = phones.some((c) => c.mobileRatio >= MIN_MOBILE_RATIO);
  return phones
    .filter((c) => !hasMobile || c.mobileRatio >= MIN_MOBILE_RATIO)
    .map(({ ddd, tel }) => ({ ddd, tel }));
}

/**
 * Identifica os pares (coluna DDD, coluna telefone) do arquivo.
 *
 * Colunas de telefone/DDD com o mesmo sufixo numérico são pareadas entre si
 * (ex: "DDD 2" com "Celular 2"); as restantes, por posição, na ordem em que
 * aparecem. O DDD pode estar embutido no próprio número.
 *
 * Com `rows`, o nome da coluna é só uma pista: vale a primeira etapa que
 * encontrar telefone de verdade nos valores (nome forte, nome fraco, só
 * conteúdo). Cada cliente nomeia as colunas de um jeito, e nenhuma lista de
 * nomes cobre todos (caso real: ME7, 2026-10-30). Todo chamador em produção
 * deve passar `rows`.
 */
function detectPhonePairs(headers, idColumn, rows) {
  const relevant = headers.filter((h) => h !== idColumn);
  const byName = pairPhonesByName(relevant, (h) => headerHasAny(h, PHONE_KEYWORDS));
  if (!rows) return byName;

  const hasPhones = (pair) => pairStats(rows, pair).valid > 0;

  const strong = byName.filter(hasPhones);
  if (strong.length) return strong;

  const weak = pairPhonesByName(
    relevant,
    (h) => headerHasAny(h, WEAK_PHONE_KEYWORDS) && !headerHasAny(h, NON_PHONE_KEYWORDS)
  ).filter(hasPhones);
  if (weak.length) return weak;

  const byContent = detectPhonePairsByContent(relevant, rows);
  // Nada parece telefone: mantém a coluna pelo nome, sem ela o erro diria que
  // a coluna não existe em vez de que os telefones são inválidos.
  return byContent.length ? byContent : byName;
}

/** Combina um par bruto (ddd, telefone) em {ddd, telefone} limpos, ou null se inválido. */
function extractDddTelefone(rawDdd, rawTel) {
  const dddDigits = onlyDigits(rawDdd);
  const telDigits = onlyDigits(rawTel);

  if (dddDigits) {
    const cleanTel = stripCountryAndTrunk(telDigits);
    if (isValidDdd(dddDigits) && isValidPhone(cleanTel)) {
      return { ddd: dddDigits, telefone: cleanTel };
    }
  }

  // Sem DDD separado (ou DDD/telefone não bateram) — tenta extrair do
  // número combinado, que é o caso do DDD "chumbado" no telefone.
  const combined = stripCountryAndTrunk(dddDigits ? `${dddDigits}${telDigits}` : telDigits);
  if (combined.length === 10 || combined.length === 11) {
    const extractedDdd = combined.slice(0, 2);
    const extractedTel = combined.slice(2);
    if (isValidDdd(extractedDdd) && isValidPhone(extractedTel)) {
      return { ddd: extractedDdd, telefone: extractedTel };
    }
  }

  return null;
}

/**
 * @param {Record<string,string>[]} rows Linhas cruas da planilha do cliente (já parseadas, com header)
 * @param {{ idColumn?: string, dedupeAcrossFile?: boolean }} [options]
 *   idColumn: força qual coluna usar como identificador (senão auto-detecta).
 *   dedupeAcrossFile: descarta telefones repetidos entre linhas diferentes, não só dentro da mesma linha.
 * @returns {{ rows: {id: string, ddd: string, telefone: string}[], report: object }}
 */
function normalizeMailing(rows, options = {}) {
  const report = {
    totalRows: rows.length,
    rowsWithPhone: 0,
    rowsWithoutPhone: 0,
    phonesExtracted: 0,
    duplicatesSkipped: 0,
    invalidSkipped: 0,
  };

  if (!rows.length) return { rows: [], report };

  const headers = Object.keys(rows[0]);
  const idColumn = detectIdColumn(headers, options.idColumn);
  // Sem excluir a coluna de id da busca: sem CPF/ID no arquivo, detectIdColumn
  // cai na primeira coluna, que pode ser justamente a do telefone. O retorno
  // (csvProcessor.js) também busca assim, e os dois precisam achar a mesma.
  const pairs = detectPhonePairs(headers, '', rows);

  if (!pairs.length) {
    throw new Error('Nenhuma coluna de telefone/DDD encontrada no arquivo');
  }

  const output = [];
  const seenGlobal = options.dedupeAcrossFile ? new Set() : null;

  for (const row of rows) {
    const id = row[idColumn] ?? '';
    const seenInRow = new Set();
    let foundAny = false;

    for (const pair of pairs) {
      const rawTel = row[pair.tel] ?? '';
      const rawDdd = pair.ddd ? row[pair.ddd] ?? '' : '';
      if (!onlyDigits(rawTel) && !onlyDigits(rawDdd)) continue;

      const extracted = extractDddTelefone(rawDdd, rawTel);
      if (!extracted) {
        report.invalidSkipped++;
        continue;
      }

      const key = `${extracted.ddd}${extracted.telefone}`;
      if (seenInRow.has(key)) continue;
      seenInRow.add(key);

      if (seenGlobal) {
        if (seenGlobal.has(key)) {
          report.duplicatesSkipped++;
          continue;
        }
        seenGlobal.add(key);
      }

      output.push({ id: String(id), ddd: extracted.ddd, telefone: extracted.telefone });
      report.phonesExtracted++;
      foundAny = true;
    }

    if (foundAny) report.rowsWithPhone++;
    else report.rowsWithoutPhone++;
  }

  return { rows: output, report };
}

// Palavras que só aparecem num cabeçalho de verdade (nome de coluna), nunca
// num CPF/telefone/nome de pessoa. Usado só para decidir se a primeira linha
// do arquivo é cabeçalho ou já é dado — não usado para escolher qual coluna é
// qual (isso é papel de detectIdColumn/detectPhonePairs).
const HEADER_KEYWORDS = [
  'ddd', 'tel', 'telefone', 'cel', 'celular', 'fone', 'phone', 'whatsapp', 'numero', 'número', 'contato',
  ...ID_COLUMN_CANDIDATES, 'nome',
];

// Compara por TOKEN inteiro (não substring solta) — bug real encontrado em
// produção (2026-08-18): substring simples fazia "APARECIDA"/"CÂNDIDO"/
// "MARCELO"/"CASTELO" (nomes de pessoa reais) casarem com os candidatos
// "id"/"cel"/"tel" só por conterem essas letras no meio da palavra, fazendo
// a primeira LINHA DE DADO de um arquivo sem cabeçalho (ex: layout "finaz")
// ser lida como se fosse cabeçalho — a linha inteira sumia do processamento.
function looksLikeRealHeader(headerFields) {
  const hasKeyword = headerFields.some((h) => {
    const tokens = normalizeHeader(String(h))
      .split(/[^\p{L}\p{N}]+/u)
      .map((t) => t.replace(/\d+$/, ''))
      .filter(Boolean);
    return tokens.some((t) => HEADER_KEYWORDS.includes(t));
  });
  if (hasKeyword) return true;

  // Sem palavra conhecida: linha de dado tem algum campo só numérico (id,
  // telefone); linha só de texto é cabeçalho com nomes que não conhecemos.
  return !headerFields.some((h) => /^[\d\s().+-]+$/.test(h) && onlyDigits(h).length > 0);
}

/** Amostra os valores de uma coluna (por posição) e decide se parecem telefone. */
function looksLikePhoneColumn(values) {
  const nonEmpty = values.filter((v) => onlyDigits(v).length > 0);
  if (nonEmpty.length === 0) return false;
  const validCount = nonEmpty.filter((v) => extractDddTelefone('', v) !== null).length;
  return validCount / nonEmpty.length >= 0.5;
}

/**
 * Alguns clientes mandam arquivo sem nenhuma linha de cabeçalho (ex: layout
 * "finaz" recebido via CRM/n8n: id;nome;telefone1;telefone2;telefone3;
 * telefone4;telefone5, direto com dado na primeira linha). Sem cabeçalho pra
 * ler nome de coluna, a única forma de saber o papel de cada posição é olhar
 * o formato dos valores: colunas onde a maioria dos valores "parece
 * telefone" viram TELEFONE_N (na ordem em que aparecem); a primeira coluna
 * que sobra vira ID (mesma regra de fallback que detectIdColumn já usa:
 * primeira coluna quando nada bate por nome); a segunda coluna que sobra
 * vira NOME. Esses nomes (ID/NOME/TELEFONE_N) não são só internos — o motor
 * de retorno reaproveita as mesmas chaves no arquivo final (download/API),
 * então usar nomes "de gente" aqui evita vazar rótulo interno tipo "campo_1"
 * pro arquivo que vai pro discador. Colunas além dessas, sem nenhum valor
 * preenchido além de TELEFONE1-5 (raro), com valor ficam como campo_N pra
 * não perder dado. As colunas TELEFONE1..TELEFONE5 sempre existem no
 * resultado, mesmo vazias — é o padrão fixo desse layout (Henrique -
 * Venditore, 2026-08-18: "sempre criar até a Coluna 7 e deixar as sem
 * informação vazias"), pra manter o cabeçalho igual em todos os arquivos
 * desse cliente, mesmo quando um lote específico só usa 1 ou 2 telefones.
 */
function synthesizeRowsFromPositions(rawRows) {
  if (!rawRows.length) return [];

  const numCols = Math.max(...rawRows.map((r) => r.length));
  const colNames = [];
  let phoneIdx = 0;
  let idAssigned = false;
  let nomeAssigned = false;

  for (let c = 0; c < numCols; c++) {
    const values = rawRows.map((r) => r[c] || '');
    if (looksLikePhoneColumn(values)) {
      phoneIdx++;
      colNames[c] = `TELEFONE${phoneIdx}`;
    } else if (!idAssigned) {
      colNames[c] = 'ID';
      idAssigned = true;
    } else if (!nomeAssigned) {
      colNames[c] = 'NOME';
      nomeAssigned = true;
    } else if (values.some((v) => v.trim() !== '')) {
      colNames[c] = `campo_${c}`;
    }
  }

  const rows = rawRows.map((row) => {
    const obj = {};
    colNames.forEach((name, c) => {
      if (!name) return;
      obj[name] = row[c] || '';
    });
    return obj;
  });

  const MAX_TELEFONE_COLUMNS = 5;
  for (let i = phoneIdx + 1; i <= MAX_TELEFONE_COLUMNS; i++) {
    const key = `TELEFONE${i}`;
    rows.forEach((r) => { r[key] = ''; });
  }

  return rows;
}

/**
 * Faz o parse do CSV pro formato que normalizeMailing espera, detectando
 * automaticamente se o arquivo tem uma linha de cabeçalho de verdade ou não.
 * @param {string} text
 * @returns {Record<string,string>[]}
 */
function parseMailingCsv(text) {
  const withHeader = Papa.parse(text, { header: true, skipEmptyLines: true });
  const headerFields = withHeader.meta.fields || [];

  if (headerFields.length === 0 || looksLikeRealHeader(headerFields)) {
    return withHeader.data;
  }

  // O que o Papa leu como "cabeçalho" era, na verdade, a primeira linha de
  // dado — reprocessa sem header pra não perder essa linha.
  const raw = Papa.parse(text, { header: false, skipEmptyLines: true });
  return synthesizeRowsFromPositions(raw.data);
}

module.exports = {
  normalizeMailing,
  extractDddTelefone,
  detectIdColumn,
  detectPhonePairs,
  parseMailingCsv,
  headerHasToken,
};
