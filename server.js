const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT) || 3456;
const APP_DIR = __dirname;
const TEMP_DIR = path.join(APP_DIR, 'temp');
const DICT_PATH = path.join(APP_DIR, 'dicionario.txt');
const INDEX_PATH = path.join(APP_DIR, 'index.html');
const CONFIG_PATH = path.join(APP_DIR, 'motor_config.json');

if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR, { recursive: true });
}

const WHISPER_MODELS_CATALOG = [
  {
    id: 'large-v3-turbo-q5_0',
    filename: 'ggml-large-v3-turbo-q5_0.bin',
    label: 'Large-v3-Turbo Q5 (Alta precisão)',
    minBytes: 150 * 1024 * 1024,
  },
  {
    id: 'large-v3-turbo',
    filename: 'ggml-large-v3-turbo.bin',
    label: 'Large-v3-Turbo F16 (Precisão máxima)',
    minBytes: 800 * 1024 * 1024,
  },
  {
    id: 'medium-q5_0',
    filename: 'ggml-medium-q5_0.bin',
    label: 'Medium Q5 (Equilíbrio)',
    minBytes: 200 * 1024 * 1024,
  },
  {
    id: 'small-q5_1',
    filename: 'ggml-small-q5_1.bin',
    label: 'Small Q5 (Leve para CPU)',
    minBytes: 80 * 1024 * 1024,
  },
];

const DEFAULT_DICTIONARY_CONTENT = [
  '# Dicionário personalizado',
  '# Um termo por linha para guiar o Whisper e corrigir a grafia.',
  '# Para substituições diretas, use: termo errado = termo correto',
  '# Exemplo:',
  '# Chat GPT = ChatGPT',
  '',
].join('\n');

const PT_COMMON_STOPWORDS = new Set([
  'para', 'como', 'mais', 'muito', 'muita', 'isso', 'esse', 'essa', 'este', 'esta', 'aqui', 'agora',
  'porque', 'quando', 'onde', 'quem', 'qual', 'todo', 'toda', 'todos', 'todas', 'tudo', 'nada',
  'pelo', 'pela', 'pelos', 'pelas', 'sobre', 'entre', 'depois', 'antes', 'ainda', 'tambem', 'entao',
  'assim', 'mesmo', 'mesma', 'outro', 'outra', 'outros', 'outras', 'pode', 'poder', 'fazer', 'feito',
  'falar', 'falou', 'disse', 'dizer', 'estar', 'estava', 'estao', 'foram', 'sendo', 'tenho', 'tinha',
  'governo', 'estado', 'cidade', 'politica', 'politico', 'publico', 'publica', 'gente', 'pessoa',
  'pessoas', 'brasil', 'brasileiro', 'tempo', 'anos', 'hoje', 'sempre', 'nunca', 'apenas', 'melhor',
  'maior', 'menor', 'novo', 'nova', 'grande', 'primeiro', 'primeira', 'segundo', 'segunda', 'caso',
  'parte', 'forma', 'modo', 'vida', 'pais', 'povo', 'casa', 'trabalho', 'questao', 'momento',
]);

let activeJob = null;
let activeSetup = false;
let lastResult = null;
const sseClients = new Set();

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function resolveExeInDir(dir, names) {
  if (!dir || !fs.existsSync(dir)) return null;
  for (const name of names) {
    const full = path.join(dir, name);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function checkCommandInPath(cmd) {
  return new Promise((resolve) => {
    const checker = process.platform === 'win32' ? 'where' : 'which';
    const proc = spawn(checker, [cmd]);
    let out = '';
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.on('error', () => resolve(null));
    proc.on('close', (code) => {
      if (code === 0 && out.trim()) {
        resolve(out.trim().split(/\r?\n/)[0].trim());
      } else {
        resolve(null);
      }
    });
  });
}

function findAvailableModels(modelDirs) {
  const found = [];
  const seen = new Set();

  if (process.env.WHISPER_MODEL && fs.existsSync(process.env.WHISPER_MODEL)) {
    const st = fs.statSync(process.env.WHISPER_MODEL);
    found.push({
      id: 'custom',
      filename: path.basename(process.env.WHISPER_MODEL),
      label: path.basename(process.env.WHISPER_MODEL),
      sizeMB: Math.round((st.size / 1024 / 1024) * 10) / 10,
      path: process.env.WHISPER_MODEL,
    });
    seen.add(path.resolve(process.env.WHISPER_MODEL).toLowerCase());
  }

  for (const m of WHISPER_MODELS_CATALOG) {
    for (const dir of modelDirs) {
      const full = path.join(dir, m.filename);
      if (fs.existsSync(full)) {
        try {
          const st = fs.statSync(full);
          if (st.size >= m.minBytes && !seen.has(path.resolve(full).toLowerCase())) {
            found.push({
              id: m.id,
              filename: m.filename,
              label: m.label,
              sizeMB: Math.round((st.size / 1024 / 1024) * 10) / 10,
              path: full,
            });
            seen.add(path.resolve(full).toLowerCase());
            break;
          }
        } catch {}
      }
    }
  }

  // Fallback: qualquer arquivo ggml-*.bin em ./modelos
  for (const dir of modelDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      const entries = fs.readdirSync(dir);
      for (const name of entries) {
        if (!/^ggml-.*\.bin$/i.test(name)) continue;
        const full = path.join(dir, name);
        const key = path.resolve(full).toLowerCase();
        if (seen.has(key)) continue;
        const st = fs.statSync(full);
        if (st.size >= 50 * 1024 * 1024) {
          found.push({
            id: name,
            filename: name,
            label: name,
            sizeMB: Math.round((st.size / 1024 / 1024) * 10) / 10,
            path: full,
          });
          seen.add(key);
        }
      }
    } catch {}
  }

  return found;
}

function loadLocalMotorConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')) || {};
    }
  } catch {}
  return {};
}

function saveLocalMotorConfig(cfg) {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({ ...cfg, updatedAt: new Date().toISOString() }, null, 2), 'utf-8');
  } catch {}
}

function autoScanExistingAssets() {
  const exeNames = process.platform === 'win32' ? ['whisper-cli.exe', 'main.exe'] : ['whisper-cli', 'main'];
  const ffmpegNames = process.platform === 'win32' ? ['ffmpeg.exe'] : ['ffmpeg'];
  const skip = new Set(['node_modules', '.git', '.cache', 'temp', 'appdata', '$recycle.bin', 'windows']);
  const home = os.homedir();

  const containers = [
    path.dirname(APP_DIR),
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
    path.join(home, 'Área de Trabalho'),
    path.join(home, 'Documentos'),
  ].filter((d, i, arr) => d && arr.indexOf(d) === i && fs.existsSync(d));

  const candidateDirs = new Set([APP_DIR]);
  const cfg = loadLocalMotorConfig();
  if (cfg.customDir && fs.existsSync(cfg.customDir)) candidateDirs.add(path.resolve(cfg.customDir));

  let count = 0;
  const MAX_DIRS = 180;
  for (const container of containers) {
    if (count >= MAX_DIRS) break;
    try {
      const entries = fs.readdirSync(container, { withFileTypes: true });
      for (const entry of entries) {
        if (count >= MAX_DIRS) break;
        if (!entry.isDirectory()) continue;
        const lower = entry.name.toLowerCase();
        if (lower.startsWith('.') || skip.has(lower)) continue;
        const full = path.join(container, entry.name);
        candidateDirs.add(path.resolve(full));
        count++;

        if (/(whisper|model|modelo|audio|transcri|cortes)/i.test(entry.name)) {
          try {
            const subs = fs.readdirSync(full, { withFileTypes: true });
            for (const sub of subs) {
              if (count >= MAX_DIRS) break;
              if (!sub.isDirectory()) continue;
              const sl = sub.name.toLowerCase();
              if (sl.startsWith('.') || skip.has(sl)) continue;
              candidateDirs.add(path.resolve(path.join(full, sub.name)));
              count++;
            }
          } catch {}
        }
      }
    } catch {}
  }

  let bestCuda = null;
  let bestVulkan = null;
  let bestCpu = null;
  let bestFfmpeg = null;
  const foundModelDirs = new Set();

  for (const dir of candidateDirs) {
    const binCands = [path.join(dir, 'bin'), dir];
    for (const bDir of binCands) {
      if (!fs.existsSync(bDir)) continue;
      if (!bestCuda) bestCuda = resolveExeInDir(path.join(bDir, 'whisper-gpu'), exeNames);
      if (!bestVulkan) bestVulkan = resolveExeInDir(path.join(bDir, 'whisper-vulkan'), exeNames);
      if (!bestCpu) {
        bestCpu = resolveExeInDir(path.join(bDir, 'whisper-cpu'), exeNames) || resolveExeInDir(bDir, exeNames);
      }
      if (!bestFfmpeg) {
        bestFfmpeg = resolveExeInDir(path.join(bDir, 'ffmpeg'), ffmpegNames) || resolveExeInDir(bDir, ffmpegNames);
      }
    }

    const modelCands = [path.join(dir, 'modelos'), path.join(dir, 'models'), dir];
    for (const mDir of modelCands) {
      if (!fs.existsSync(mDir)) continue;
      try {
        const files = fs.readdirSync(mDir);
        if (files.some((f) => /^ggml-.*\.bin$/i.test(f))) {
          foundModelDirs.add(mDir);
        }
      } catch {}
    }
  }

  return {
    bestCuda,
    bestVulkan,
    bestCpu,
    bestFfmpeg,
    foundModelDirs: Array.from(foundModelDirs),
  };
}

async function detectEngineStatus() {
  const exeNames = process.platform === 'win32' ? ['whisper-cli.exe', 'main.exe'] : ['whisper-cli', 'main'];
  const localBin = path.join(APP_DIR, 'bin');
  const scanned = autoScanExistingAssets();
  const modelDirs = Array.from(
    new Set([
      path.join(APP_DIR, 'modelos'),
      path.join(APP_DIR, 'models'),
      ...scanned.foundModelDirs,
    ].filter((d) => fs.existsSync(d)))
  );

  const envWhisper = process.env.WHISPER_BIN && fs.existsSync(process.env.WHISPER_BIN) ? process.env.WHISPER_BIN : null;
  const cudaBin = resolveExeInDir(path.join(localBin, 'whisper-gpu'), exeNames) || scanned.bestCuda;
  const vulkanBin = resolveExeInDir(path.join(localBin, 'whisper-vulkan'), exeNames) || scanned.bestVulkan;
  const cpuBin =
    resolveExeInDir(path.join(localBin, 'whisper-cpu'), exeNames) ||
    resolveExeInDir(localBin, exeNames) ||
    scanned.bestCpu;
  const pathWhisper = envWhisper || (await checkCommandInPath('whisper-cli'));

  const envFfmpeg = process.env.FFMPEG_BIN && fs.existsSync(process.env.FFMPEG_BIN) ? process.env.FFMPEG_BIN : null;
  const localFfmpeg = resolveExeInDir(path.join(localBin, 'ffmpeg'), ['ffmpeg.exe', 'ffmpeg']);
  const ffmpegBin = envFfmpeg || localFfmpeg || scanned.bestFfmpeg || (await checkCommandInPath('ffmpeg'));

  const models = findAvailableModels(modelDirs);
  const activeModel = models[0] || null;

  return {
    ready: Boolean(ffmpegBin && activeModel && (cudaBin || vulkanBin || cpuBin || pathWhisper)),
    ffmpegBin,
    cudaBin,
    vulkanBin,
    cpuBin,
    pathWhisper,
    models,
    activeModel,
    threads: Math.max(2, Math.min(8, (os.cpus()?.length || 4) - 1)),
    dictionaryPath: DICT_PATH,
    dictionaryCount: readDictionaryTerms().length,
  };
}

function ensureDictionaryFile() {
  if (!fs.existsSync(DICT_PATH)) {
    fs.writeFileSync(DICT_PATH, DEFAULT_DICTIONARY_CONTENT, 'utf-8');
  }
}

function readDictionaryRaw() {
  ensureDictionaryFile();
  try {
    return fs.readFileSync(DICT_PATH, 'utf-8');
  } catch {
    return DEFAULT_DICTIONARY_CONTENT;
  }
}

function readDictionaryTerms() {
  const raw = readDictionaryRaw();
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  return Array.from(new Set(lines));
}

function saveDictionaryRaw(text) {
  const normalized = String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .trimEnd() + '\n';
  fs.writeFileSync(DICT_PATH, normalized, 'utf-8');
  return readDictionaryTerms();
}

function ptPhoneticKey(raw) {
  let s = String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
  if (!s) return '';
  s = s.replace(/^h+/, '').replace(/h+$/, '');
  s = s
    .replace(/ph/g, 'f')
    .replace(/th/g, 't')
    .replace(/rh/g, 'r')
    .replace(/y/g, 'i')
    .replace(/qu([ei])/g, 'k$1')
    .replace(/sc([ei])/g, 's$1')
    .replace(/c([ei])/g, 's$1')
    .replace(/c([aoulr])/g, 'k$1')
    .replace(/c$/g, 'k')
    .replace(/z/g, 's')
    .replace(/([a-z])\1+/g, '$1');
  return s;
}

function splitWordPunctuation(raw) {
  const m = String(raw || '').match(/^([("'«„“‘\[¿¡]*)(.*?)([.,;:!?…)"'»”’\]\-]*)$/);
  if (!m) return { lead: '', core: String(raw || ''), trail: '' };
  return { lead: m[1] || '', core: m[2] || '', trail: m[3] || '' };
}

function applyDictionaryCorrectionsToWords(words, dictionaryTerms = []) {
  if (!Array.isArray(words) || words.length === 0 || !Array.isArray(dictionaryTerms) || dictionaryTerms.length === 0) {
    return words;
  }

  const explicitRules = [];
  const multiWordRules = [];
  const singleWordMap = new Map();

  for (const rawLine of dictionaryTerms) {
    const line = String(rawLine || '').trim();
    if (!line || line.startsWith('#')) continue;

    const arrowMatch = line.match(/^(.+?)(?:\s*=>\s*|\s*=\s*)(.+)$/);
    if (arrowMatch) {
      const fromTokens = arrowMatch[1].trim().split(/\s+/).filter(Boolean);
      const toTokens = arrowMatch[2].trim().split(/\s+/).filter(Boolean);
      if (fromTokens.length > 0 && toTokens.length > 0) {
        explicitRules.push({
          fromKeys: fromTokens.map((t) => ptPhoneticKey(t)).filter(Boolean),
          toTokens,
        });
      }
      continue;
    }

    const tokens = line.split(/\s+/).filter(Boolean);
    if (tokens.length >= 2) {
      const keys = tokens.map((t) => ptPhoneticKey(t));
      if (keys.every(Boolean)) {
        multiWordRules.push({ keys, tokens });
      }
    } else if (tokens.length === 1) {
      const single = tokens[0];
      const key = ptPhoneticKey(single);
      const plainLower = single
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');
      const isDistinctive =
        /[A-Z].*[A-Z]/.test(single) ||
        /[.\-]/.test(single) ||
        (key.length >= 4 && !PT_COMMON_STOPWORDS.has(plainLower) && !PT_COMMON_STOPWORDS.has(key));
      if (key && isDistinctive && !singleWordMap.has(key)) {
        singleWordMap.set(key, single);
      }
    }
  }

  explicitRules.sort((a, b) => b.fromKeys.length - a.fromKeys.length);
  multiWordRules.sort((a, b) => b.keys.length - a.keys.length);

  const out = words.map((w) => ({ ...w }));

  const replaceSpan = (startIdx, spanLen, newTokens) => {
    const firstParts = splitWordPunctuation(out[startIdx].palavra);
    const lastParts = splitWordPunctuation(out[startIdx + spanLen - 1].palavra);

    if (newTokens.length === spanLen) {
      for (let k = 0; k < spanLen; k++) {
        const curParts = splitWordPunctuation(out[startIdx + k].palavra);
        const lead = k === 0 ? firstParts.lead : curParts.lead;
        const trail = k === spanLen - 1 ? lastParts.trail : curParts.trail;
        out[startIdx + k].palavra = `${lead}${newTokens[k]}${trail}`;
      }
      return spanLen;
    }

    const spanStartMs = out[startIdx].inicioMs;
    const spanEndMs = out[startIdx + spanLen - 1].fimMs;
    const totalDur = Math.max(60, spanEndMs - spanStartMs);
    const totalChars = newTokens.reduce((s, t) => s + t.length, 0) || 1;
    let cursor = spanStartMs;
    const replacement = newTokens.map((tok, k) => {
      const dur =
        k === newTokens.length - 1
          ? Math.max(40, spanEndMs - cursor)
          : Math.max(40, Math.round((tok.length / totalChars) * totalDur));
      const piece = `${k === 0 ? firstParts.lead : ''}${tok}${k === newTokens.length - 1 ? lastParts.trail : ''}`;
      const item = { palavra: piece, inicioMs: cursor, fimMs: cursor + dur };
      cursor += dur;
      return item;
    });
    out.splice(startIdx, spanLen, ...replacement);
    return replacement.length;
  };

  let i = 0;
  while (i < out.length) {
    let matched = false;

    for (const rule of explicitRules) {
      const len = rule.fromKeys.length;
      if (len === 0 || i + len > out.length) continue;
      let ok = true;
      for (let k = 0; k < len; k++) {
        if (ptPhoneticKey(splitWordPunctuation(out[i + k].palavra).core) !== rule.fromKeys[k]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        i += replaceSpan(i, len, rule.toTokens);
        matched = true;
        break;
      }
    }
    if (matched) continue;

    for (const rule of multiWordRules) {
      const len = rule.keys.length;
      if (i + len > out.length) continue;
      let ok = true;
      for (let k = 0; k < len; k++) {
        if (ptPhoneticKey(splitWordPunctuation(out[i + k].palavra).core) !== rule.keys[k]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        i += replaceSpan(i, len, rule.tokens);
        matched = true;
        break;
      }
    }
    if (matched) continue;

    const parts = splitWordPunctuation(out[i].palavra);
    const singleKey = ptPhoneticKey(parts.core);
    if (singleKey && singleWordMap.has(singleKey)) {
      const canonical = singleWordMap.get(singleKey);
      if (parts.core !== canonical) {
        out[i].palavra = `${parts.lead}${canonical}${parts.trail}`;
      }
    }

    i++;
  }

  return out;
}

function buildPrompt(dictionaryTerms, contextText) {
  const promptTerms = [];
  for (const line of dictionaryTerms) {
    const arrow = line.match(/^.+?(?:\s*=>\s*|\s*=\s*)(.+)$/);
    const term = arrow ? arrow[1].trim() : line.trim();
    if (term) promptTerms.push(term);
  }
  const unique = Array.from(new Set(promptTerms));
  const ctx = String(contextText || '').trim();
  const base = ctx ? `${ctx}. ` : '';
  return unique.length > 0 ? `${base}${unique.join(', ')}.` : base.trim();
}

function formatSrtMs(ms) {
  const safeMs = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(safeMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const rem = safeMs % 1000;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(rem, 3)}`;
}

function parseWhisperOjf(ojfRaw) {
  const segments = Array.isArray(ojfRaw?.transcription)
    ? ojfRaw.transcription
    : Array.isArray(ojfRaw?.result?.transcription)
    ? ojfRaw.result.transcription
    : [];

  const mergedWords = [];
  const isSpecial = (txt) => {
    const t = txt.trim();
    if (!t) return true;
    if (/^\[_?(?:BEG|EOT|TT_\d+|BLANK_AUDIO|INAUDIBLE|MUSIC|APPLAUSE|LAUGHTER).*\]$/i.test(t)) return true;
    if (/^\[\*.*\]$/.test(t)) return true;
    return false;
  };

  for (const seg of segments) {
    const segFrom = Number(seg?.offsets?.from) || 0;
    const segTo = Number(seg?.offsets?.to) || segFrom;
    const tokens = Array.isArray(seg?.tokens) ? seg.tokens : [];

    if (tokens.length === 0 && typeof seg?.text === 'string' && seg.text.trim()) {
      const segWords = seg.text.trim().split(/\s+/).filter(Boolean);
      const totalDur = Math.max(100, segTo - segFrom);
      const totalChars = segWords.reduce((a, w) => a + w.length, 0) || 1;
      let cursor = segFrom;
      for (let i = 0; i < segWords.length; i++) {
        const w = segWords[i];
        const wDur =
          i === segWords.length - 1
            ? Math.max(40, segTo - cursor)
            : Math.max(40, Math.round((w.length / totalChars) * totalDur));
        mergedWords.push({ palavra: w, inicioMs: cursor, fimMs: cursor + wDur });
        cursor += wDur;
      }
      continue;
    }

    for (const tok of tokens) {
      const rawText = String(tok?.text ?? '');
      if (isSpecial(rawText)) continue;

      const tFrom =
        typeof tok?.offsets?.from === 'number' ? Math.max(0, Math.round(tok.offsets.from)) : segFrom;
      const tTo =
        typeof tok?.offsets?.to === 'number'
          ? Math.max(tFrom + 20, Math.round(tok.offsets.to))
          : Math.max(tFrom + 40, segTo);

      const hasLeadingSpace = /^\s/.test(rawText);
      const piece = rawText.trim();
      if (!piece) continue;

      const isPurePunctuation = /^[,.;:!?…\)\]"'»]+$/.test(piece);
      const prev = mergedWords[mergedWords.length - 1];
      const shouldAttach =
        Boolean(prev) &&
        (!hasLeadingSpace || isPurePunctuation || /^['’\-]/.test(piece) || /['’\-]$/.test(prev.palavra));

      if (shouldAttach && prev) {
        prev.palavra = `${prev.palavra}${piece}`;
        prev.fimMs = Math.max(prev.fimMs, tTo);
      } else {
        mergedWords.push({ palavra: piece, inicioMs: tFrom, fimMs: tTo });
      }
    }
  }

  for (let i = 0; i < mergedWords.length; i++) {
    const cur = mergedWords[i];
    if (cur.fimMs <= cur.inicioMs) cur.fimMs = cur.inicioMs + 60;
    if (i > 0 && cur.inicioMs < mergedWords[i - 1].inicioMs) {
      cur.inicioMs = mergedWords[i - 1].inicioMs;
      if (cur.fimMs <= cur.inicioMs) cur.fimMs = cur.inicioMs + 60;
    }
  }

  return mergedWords;
}

function buildTextAndSrt(rawWords, dictionaryTerms, contextTerms = []) {
  const combinedTerms = [...dictionaryTerms, ...contextTerms];
  const correctedWords = applyDictionaryCorrectionsToWords(rawWords, combinedTerms);

  const text = correctedWords
    .map((w) => w.palavra)
    .join(' ')
    .replace(/\s+([.,;:!?…])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  const cues = [];
  let buf = [];
  for (let i = 0; i < correctedWords.length; i++) {
    const w = correctedWords[i];
    buf.push(w);
    const next = correctedWords[i + 1];
    const endsSentence = /[.!?…]$/.test(w.palavra);
    const bigPause = next && next.inicioMs - w.fimMs > 900;
    const tooLong = buf.length >= 10 || buf.map((x) => x.palavra).join(' ').length >= 68;
    if (!next || endsSentence || bigPause || tooLong) {
      cues.push({
        startMs: buf[0].inicioMs,
        endMs: Math.max(buf[0].inicioMs + 250, buf[buf.length - 1].fimMs),
        text: buf.map((x) => x.palavra).join(' '),
      });
      buf = [];
    }
  }

  const srt = cues
    .map((c, idx) => `${idx + 1}\n${formatSrtMs(c.startMs)} --> ${formatSrtMs(c.endMs)}\n${c.text}`)
    .join('\n\n');

  const sentences = [];
  let sBuf = [];
  for (let i = 0; i < correctedWords.length; i++) {
    const w = correctedWords[i];
    sBuf.push(w);
    const next = correctedWords[i + 1];
    const endsSentence = /[.!?…]$/.test(w.palavra);
    const bigPause = next && next.inicioMs - w.fimMs > 1400;
    const tooLong = sBuf.length >= 34;
    if (!next || endsSentence || bigPause || tooLong) {
      const sentenceText = sBuf
        .map((x) => x.palavra)
        .join(' ')
        .replace(/\s+([.,;:!?…])/g, '$1')
        .trim();
      if (sentenceText) {
        sentences.push({
          startMs: sBuf[0].inicioMs,
          endMs: Math.max(sBuf[0].inicioMs + 300, sBuf[sBuf.length - 1].fimMs),
          text: sentenceText,
        });
      }
      sBuf = [];
    }
  }

  let correctionsCount = 0;
  if (rawWords.length === correctedWords.length) {
    for (let i = 0; i < rawWords.length; i++) {
      if (rawWords[i].palavra !== correctedWords[i].palavra) correctionsCount++;
    }
  }

  return { text, srt, sentences, wordCount: correctedWords.length, correctionsCount };
}

function runFfmpegToWav(ffmpegBin, inputPath, wavPath, jobState) {
  return new Promise((resolve, reject) => {
    if (jobState.cancelled) return reject(new Error('Transcrição cancelada pelo usuário.'));
    const args = ['-y', '-i', inputPath, '-vn', '-acodec', 'pcm_s16le', '-ar', '16000', '-ac', '1', wavPath];
    const proc = spawn(ffmpegBin, args, { windowsHide: true });
    jobState.proc = proc;
    let errTail = '';
    proc.stderr.on('data', (d) => {
      errTail = (errTail + d.toString()).slice(-1500);
    });
    proc.on('error', (err) => {
      jobState.proc = null;
      reject(err);
    });
    proc.on('close', (code) => {
      jobState.proc = null;
      if (jobState.cancelled) return reject(new Error('Transcrição cancelada pelo usuário.'));
      if (code === 0 && fs.existsSync(wavPath)) {
        resolve();
      } else {
        reject(new Error(`FFmpeg falhou (código ${code}): ${errTail.slice(-300)}`));
      }
    });
  });
}

async function runWhisperWithFailsafe({ engine, wavPath, modelPath, outPrefix, prompt, mode, jobState, onProgress }) {
  const attempts = [];
  if (mode !== 'cpu') {
    if (engine.cudaBin) {
      attempts.push({ bin: engine.cudaBin, flags: [], label: 'GPU NVIDIA (CUDA)' });
    }
    if (engine.vulkanBin) {
      attempts.push({ bin: engine.vulkanBin, flags: [], label: 'GPU Vulkan' });
    }
  }
  if (engine.cpuBin) {
    attempts.push({ bin: engine.cpuBin, flags: [], label: `CPU (${engine.threads} threads)` });
  }
  if (engine.cudaBin || engine.vulkanBin) {
    attempts.push({
      bin: engine.vulkanBin || engine.cudaBin,
      flags: ['-ng'],
      label: `CPU --no-gpu (${engine.threads} threads)`,
    });
  }
  if (engine.pathWhisper) {
    attempts.push({
      bin: engine.pathWhisper,
      flags: mode === 'cpu' ? ['-ng'] : [],
      label: 'whisper-cli do sistema',
    });
  }

  if (attempts.length === 0) {
    throw new Error('Nenhum executável whisper-cli encontrado.');
  }

  let lastErr = null;
  for (let i = 0; i < attempts.length; i++) {
    if (jobState.cancelled) throw new Error('Transcrição cancelada pelo usuário.');
    const att = attempts[i];
    try {
      onProgress({
        stage: 'transcribing',
        pct: 5,
        message: i === 0 ? `Transcrevendo via ${att.label}...` : `Alternando para ${att.label}...`,
        engineLabel: att.label,
      });

      await new Promise((resolve, reject) => {
        const args = [
          ...att.flags,
          '-m', modelPath,
          '-f', wavPath,
          '-l', 'pt',
          '-osrt',
          '-ojf',
          '-pp',
          '-of', outPrefix,
          ...(prompt ? ['--prompt', prompt] : []),
          '-t', String(engine.threads),
        ];
        const binDir = path.dirname(att.bin);
        const pathSep = process.platform === 'win32' ? ';' : ':';
        const proc = spawn(att.bin, args, {
          cwd: APP_DIR,
          windowsHide: true,
          env: { ...process.env, PATH: `${binDir}${pathSep}${process.env.PATH || ''}` },
        });
        jobState.proc = proc;
        let tail = '';

        const handleChunk = (chunk) => {
          const text = chunk.toString();
          tail = (tail + text).slice(-2500);
          const matches = Array.from(text.matchAll(/progress\s*=\s*(\d+)%/gi));
          if (matches.length > 0) {
            const pct = Math.max(5, Math.min(99, Number(matches[matches.length - 1][1])));
            onProgress({
              stage: 'transcribing',
              pct,
              message: `Transcrevendo (${att.label}): ${pct}%`,
              engineLabel: att.label,
            });
          }
        };

        proc.stdout.on('data', handleChunk);
        proc.stderr.on('data', handleChunk);
        proc.on('error', (err) => {
          jobState.proc = null;
          reject(err);
        });
        proc.on('close', (code) => {
          jobState.proc = null;
          if (jobState.cancelled) return reject(new Error('Transcrição cancelada pelo usuário.'));
          if (code === 0 && fs.existsSync(`${outPrefix}.json`)) {
            resolve();
          } else {
            reject(new Error(`Código ${code}: ${tail.slice(-300)}`));
          }
        });
      });

      return { engineLabel: att.label, jsonPath: `${outPrefix}.json` };
    } catch (err) {
      if (jobState.cancelled) throw err;
      lastErr = err;
    }
  }

  throw new Error(`Todas as tentativas do Whisper falharam: ${lastErr?.message || 'Erro desconhecido'}`);
}

function safeUnlink(p) {
  try {
    if (p && fs.existsSync(p)) fs.unlinkSync(p);
  } catch {}
}

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true }
    );
    let out = '';
    let err = '';
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.stderr.on('data', (d) => (err += d.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(out.trim());
      else reject(new Error(err.trim() || out.trim() || `PowerShell falhou (código ${code})`));
    });
  });
}

async function hasNvidiaGpu() {
  if (process.platform !== 'win32') return false;
  try {
    const out = await runPowerShell('Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name');
    return /nvidia/i.test(out);
  } catch {
    return false;
  }
}

async function runAuthorizedSetup({ wantFfmpeg, wantWhisper, modelId }) {
  const isWin = process.platform === 'win32';
  const binDir = path.join(APP_DIR, 'bin');
  const modelsDir = path.join(APP_DIR, 'modelos');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(modelsDir, { recursive: true });
  fs.mkdirSync(TEMP_DIR, { recursive: true });

  const emit = (pct, message) => broadcast('setup', { pct, message });

  if (!isWin) {
    throw new Error('A instalação automática por janela está disponível no Windows. Em macOS ou Linux, use a opção manual descrita no README.');
  }

  // 1. FFmpeg portátil
  if (wantFfmpeg) {
    emit(10, 'Baixando FFmpeg portátil (apenas desta vez)...');
    const ffmpegDir = path.join(binDir, 'ffmpeg');
    fs.mkdirSync(ffmpegDir, { recursive: true });
    const ps = [
      "$ProgressPreference = 'SilentlyContinue'",
      "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12",
      "$ErrorActionPreference = 'Stop'",
      `$zipPath = '${path.join(TEMP_DIR, 'ffmpeg_setup.zip').replace(/'/g, "''")}'`,
      `$extPath = '${path.join(TEMP_DIR, 'ffmpeg_ext').replace(/'/g, "''")}'`,
      `$dstDir = '${ffmpegDir.replace(/'/g, "''")}'`,
      "if (Test-Path $extPath) { Remove-Item -Recurse -Force $extPath }",
      "Invoke-WebRequest -Uri 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile $zipPath -UseBasicParsing",
      "Expand-Archive -Path $zipPath -DestinationPath $extPath -Force",
      "Get-ChildItem -Path $extPath -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1 | Copy-Item -Destination (Join-Path $dstDir 'ffmpeg.exe') -Force",
      "Get-ChildItem -Path $extPath -Recurse -Filter 'ffprobe.exe' | Select-Object -First 1 | Copy-Item -Destination (Join-Path $dstDir 'ffprobe.exe') -Force",
      "Remove-Item -Force $zipPath -ErrorAction SilentlyContinue",
      "Remove-Item -Recurse -Force $extPath -ErrorAction SilentlyContinue",
    ].join('; ');
    await runPowerShell(ps);
    emit(32, 'FFmpeg pronto.');
  }

  // 2. Binários whisper.cpp (CPU e CUDA se houver GPU NVIDIA)
  if (wantWhisper) {
    const nvidia = await hasNvidiaGpu();
    emit(40, nvidia ? 'GPU NVIDIA detectada. Baixando whisper.cpp (CPU + CUDA)...' : 'Baixando whisper.cpp (CPU)...');
    const cpuDir = path.join(binDir, 'whisper-cpu');
    const gpuDir = path.join(binDir, 'whisper-gpu');
    fs.mkdirSync(cpuDir, { recursive: true });
    if (nvidia) fs.mkdirSync(gpuDir, { recursive: true });

    const ps = [
      "$ProgressPreference = 'SilentlyContinue'",
      "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12",
      "$ErrorActionPreference = 'Stop'",
      "$headers = @{ 'User-Agent' = 'Transcritor-Whisper-Local' }",
      "$relList = Invoke-RestMethod -Uri 'https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=15' -Headers $headers",
      "$release = $relList | Where-Object { $_.assets -and ($_.assets | Where-Object { $_.name -match 'whisper-bin-x64\\.zip$' }) } | Select-Object -First 1",
      "if (-not $release) { throw 'Release Windows do whisper.cpp não encontrada.' }",
      `$cpuZip = '${path.join(TEMP_DIR, 'whisper_cpu.zip').replace(/'/g, "''")}'`,
      `$cpuExt = '${path.join(TEMP_DIR, 'whisper_cpu_ext').replace(/'/g, "''")}'`,
      `$cpuDst = '${cpuDir.replace(/'/g, "''")}'`,
      "$cAsset = $release.assets | Where-Object { $_.name -eq 'whisper-bin-x64.zip' } | Select-Object -First 1",
      "if ($cAsset) {",
      "  Invoke-WebRequest -Uri $cAsset.browser_download_url -OutFile $cpuZip -UseBasicParsing",
      "  if (Test-Path $cpuExt) { Remove-Item -Recurse -Force $cpuExt }",
      "  Expand-Archive -Path $cpuZip -DestinationPath $cpuExt -Force",
      "  Get-ChildItem -Path $cpuExt -Recurse -File | Where-Object { $_.Extension -in '.exe','.dll' } | Copy-Item -Destination $cpuDst -Force",
      "  Remove-Item -Force $cpuZip -ErrorAction SilentlyContinue",
      "  Remove-Item -Recurse -Force $cpuExt -ErrorAction SilentlyContinue",
      "}",
      nvidia
        ? [
            `$gpuZip = '${path.join(TEMP_DIR, 'whisper_gpu.zip').replace(/'/g, "''")}'`,
            `$gpuExt = '${path.join(TEMP_DIR, 'whisper_gpu_ext').replace(/'/g, "''")}'`,
            `$gpuDst = '${gpuDir.replace(/'/g, "''")}'`,
            "$gAsset = $release.assets | Where-Object { $_.name -match 'win-cuda-12\\.4.*x64\\.zip$' } | Select-Object -First 1",
            "if (-not $gAsset) { $gAsset = $release.assets | Where-Object { $_.name -match 'win-cuda-12.*x64\\.zip$|cublas-12.*x64\\.zip$' } | Select-Object -First 1 }",
            "if ($gAsset) {",
            "  Invoke-WebRequest -Uri $gAsset.browser_download_url -OutFile $gpuZip -UseBasicParsing",
            "  if (Test-Path $gpuExt) { Remove-Item -Recurse -Force $gpuExt }",
            "  Expand-Archive -Path $gpuZip -DestinationPath $gpuExt -Force",
            "  Get-ChildItem -Path $gpuExt -Recurse -File | Where-Object { $_.Extension -in '.exe','.dll' } | Copy-Item -Destination $gpuDst -Force",
            "  Remove-Item -Force $gpuZip -ErrorAction SilentlyContinue",
            "  Remove-Item -Recurse -Force $gpuExt -ErrorAction SilentlyContinue",
            "}",
          ].join('; ')
        : '',
    ].filter(Boolean).join('; ');

    await runPowerShell(ps);
    emit(65, 'Executáveis do whisper.cpp prontos.');
  }

  // 3. Modelo de voz GGML
  if (modelId) {
    const modelMap = {
      'large-v3-turbo-q5_0': {
        filename: 'ggml-large-v3-turbo-q5_0.bin',
        url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
        label: 'Large-v3-Turbo Q5 (~547 MB)',
      },
      'small-q5_1': {
        filename: 'ggml-small-q5_1.bin',
        url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
        label: 'Small Q5 (~190 MB)',
      },
    };
    const chosen = modelMap[modelId] || modelMap['large-v3-turbo-q5_0'];
    const targetFile = path.join(modelsDir, chosen.filename);
    const partFile = `${targetFile}.part`;
    emit(72, `Baixando modelo ${chosen.label}. Aguarde alguns instantes...`);
    const ps = [
      "$ProgressPreference = 'SilentlyContinue'",
      "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12",
      "$ErrorActionPreference = 'Stop'",
      `Invoke-WebRequest -Uri '${chosen.url}' -OutFile '${partFile.replace(/'/g, "''")}' -UseBasicParsing`,
      `Move-Item -Force '${partFile.replace(/'/g, "''")}' '${targetFile.replace(/'/g, "''")}'`,
    ].join('; ');
    await runPowerShell(ps);
    emit(98, 'Modelo salvo com sucesso.');
  }

  emit(100, 'Configuração concluída! Você já pode transcrever offline.');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  const pathname = url.pathname;

  try {
    if (req.method === 'GET' && pathname === '/') {
      const html = fs.readFileSync(INDEX_PATH, 'utf-8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/status') {
      const engine = await detectEngineStatus();
      return sendJson(res, 200, {
        ok: true,
        engine,
        platform: process.platform,
        setupBusy: activeSetup,
        busy: Boolean(activeJob),
        hasLastResult: Boolean(lastResult),
      });
    }

    if (req.method === 'POST' && pathname === '/api/setup/pasta') {
      const body = await readJsonBody(req);
      const rawDir = String(body.dir || '').trim().replace(/^["']+|["']+$/g, '');
      if (!rawDir || !fs.existsSync(rawDir) || !fs.statSync(rawDir).isDirectory()) {
        return sendJson(res, 400, { ok: false, error: 'Pasta inválida ou não encontrada.' });
      }
      saveLocalMotorConfig({ customDir: path.resolve(rawDir) });
      const engine = await detectEngineStatus();
      return sendJson(res, 200, { ok: true, engine });
    }

    if (req.method === 'POST' && pathname === '/api/setup/instalar') {
      if (activeSetup) {
        return sendJson(res, 409, { ok: false, error: 'A instalação já está em andamento.' });
      }
      const body = await readJsonBody(req);
      if (body.confirmed !== true) {
        return sendJson(res, 400, {
          ok: false,
          error: 'É necessário confirmar a permissão antes de iniciar o download.',
        });
      }
      activeSetup = true;
      try {
        await runAuthorizedSetup({
          wantFfmpeg: Boolean(body.wantFfmpeg),
          wantWhisper: Boolean(body.wantWhisper),
          modelId: body.wantModel ? String(body.modelId || 'large-v3-turbo-q5_0') : null,
        });
        const engine = await detectEngineStatus();
        return sendJson(res, 200, { ok: true, engine });
      } catch (err) {
        const msg = err?.message || 'Erro durante a instalação automática.';
        broadcast('setup', { pct: 0, message: msg, error: true });
        return sendJson(res, 500, { ok: false, error: msg });
      } finally {
        activeSetup = false;
      }
    }

    if (req.method === 'GET' && pathname === '/api/dicionario') {
      const raw = readDictionaryRaw();
      const terms = readDictionaryTerms();
      return sendJson(res, 200, {
        ok: true,
        raw,
        count: terms.length,
        path: DICT_PATH,
      });
    }

    if (req.method === 'POST' && pathname === '/api/dicionario') {
      const body = await readJsonBody(req);
      const terms = saveDictionaryRaw(body.raw ?? '');
      return sendJson(res, 200, { ok: true, count: terms.length });
    }

    if (req.method === 'POST' && pathname === '/api/reaplicar-dicionario') {
      if (!lastResult || !Array.isArray(lastResult.rawWords)) {
        return sendJson(res, 400, { ok: false, error: 'Nenhuma transcrição recente em memória.' });
      }
      const body = await readJsonBody(req);
      if (typeof body.raw === 'string') {
        saveDictionaryRaw(body.raw);
      }
      const dictTerms = readDictionaryTerms();
      const ctxTerms = String(body.context ?? lastResult.context ?? '')
        .split(/[,;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const built = buildTextAndSrt(lastResult.rawWords, dictTerms, ctxTerms);
      return sendJson(res, 200, {
        ok: true,
        ...built,
        filename: lastResult.filename,
        durationSec: lastResult.durationSec,
        engineLabel: lastResult.engineLabel,
      });
    }

    if (req.method === 'POST' && pathname === '/api/cancelar') {
      if (activeJob) {
        activeJob.cancelled = true;
        if (activeJob.proc) {
          try {
            activeJob.proc.kill('SIGKILL');
          } catch {
            try { activeJob.proc.kill(); } catch {}
          }
        }
        broadcast('progress', { stage: 'cancelled', pct: 0, message: 'Transcrição cancelada.' });
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 200, { ok: true, message: 'Nenhum processo ativo.' });
    }

    if (req.method === 'POST' && pathname === '/api/transcrever') {
      if (activeJob) {
        return sendJson(res, 409, { ok: false, error: 'Já existe uma transcrição em andamento.' });
      }

      const engine = await detectEngineStatus();
      if (!engine.ready) {
        return sendJson(res, 400, {
          ok: false,
          error: 'Motor whisper.cpp, modelo ggml-*.bin ou FFmpeg não encontrados. Confira o README.',
        });
      }

      const originalName = path.basename(decodeURIComponent(url.searchParams.get('filename') || 'audio.mp3'));
      const contextText = String(url.searchParams.get('context') || '').trim();
      const mode = url.searchParams.get('mode') === 'cpu' ? 'cpu' : 'auto';
      const safeExt = path.extname(originalName).replace(/[^a-zA-Z0-9.]/g, '') || '.mp3';
      const stamp = Date.now();
      const inputPath = path.join(TEMP_DIR, `upload_${stamp}${safeExt}`);
      const wavPath = path.join(TEMP_DIR, `audio_${stamp}_16k.wav`);
      const outPrefix = path.join(TEMP_DIR, `out_${stamp}`);

      const jobState = { proc: null, cancelled: false };
      activeJob = jobState;
      const startedAt = Date.now();

      try {
        broadcast('progress', { stage: 'uploading', pct: 2, message: `Recebendo ${originalName}...` });

        await new Promise((resolve, reject) => {
          const ws = fs.createWriteStream(inputPath);
          req.pipe(ws);
          ws.on('finish', resolve);
          ws.on('error', reject);
          req.on('error', reject);
        });

        broadcast('progress', { stage: 'extracting', pct: 4, message: 'Convertendo áudio para 16kHz mono (FFmpeg)...' });
        await runFfmpegToWav(engine.ffmpegBin, inputPath, wavPath, jobState);

        const dictTerms = readDictionaryTerms();
        const prompt = buildPrompt(dictTerms, contextText);

        const whisperRes = await runWhisperWithFailsafe({
          engine,
          wavPath,
          modelPath: engine.activeModel.path,
          outPrefix,
          prompt,
          mode,
          jobState,
          onProgress: (p) => broadcast('progress', p),
        });

        broadcast('progress', { stage: 'polishing', pct: 99, message: 'Aplicando dicionário fonético...' });
        const ojfRaw = JSON.parse(fs.readFileSync(whisperRes.jsonPath, 'utf-8'));
        const rawWords = parseWhisperOjf(ojfRaw);
        const ctxTerms = contextText
          .split(/[,;\n]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const built = buildTextAndSrt(rawWords, dictTerms, ctxTerms);
        const durationSec = Math.round((Date.now() - startedAt) / 100) / 10;

        lastResult = {
          rawWords,
          filename: originalName,
          context: contextText,
          durationSec,
          engineLabel: whisperRes.engineLabel,
        };

        broadcast('progress', {
          stage: 'done',
          pct: 100,
          message: `Concluído em ${durationSec}s via ${whisperRes.engineLabel}.`,
          engineLabel: whisperRes.engineLabel,
        });

        return sendJson(res, 200, {
          ok: true,
          ...built,
          filename: originalName,
          durationSec,
          engineLabel: whisperRes.engineLabel,
          modelLabel: engine.activeModel.label,
        });
      } catch (err) {
        const msg = err?.message || 'Erro durante a transcrição.';
        broadcast('progress', { stage: jobState.cancelled ? 'cancelled' : 'error', pct: 0, message: msg });
        return sendJson(res, jobState.cancelled ? 499 : 500, { ok: false, error: msg });
      } finally {
        activeJob = null;
        safeUnlink(inputPath);
        safeUnlink(wavPath);
        safeUnlink(`${outPrefix}.json`);
        safeUnlink(`${outPrefix}.srt`);
      }
    }

    return sendJson(res, 404, { ok: false, error: 'Rota não encontrada.' });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: err?.message || 'Erro interno do servidor.' });
  }
});

ensureDictionaryFile();
server.listen(PORT, '127.0.0.1', async () => {
  const st = await detectEngineStatus();
  console.log('======================================================');
  console.log('  Transcritor Whisper Local');
  console.log(`  Interface : http://localhost:${PORT}`);
  console.log(`  Modelo    : ${st.activeModel ? st.activeModel.filename : 'Nao encontrado'}`);
  console.log(`  GPU CUDA  : ${st.cudaBin ? 'Pronta' : 'Indisponivel'}`);
  console.log(`  CPU       : ${st.cpuBin ? 'Pronta' : 'Indisponivel'}`);
  console.log(`  FFmpeg    : ${st.ffmpegBin ? 'Pronto' : 'Nao encontrado'}`);
  console.log(`  Dicionario: ${DICT_PATH} (${st.dictionaryCount} termos)`);
  console.log('======================================================');
});
