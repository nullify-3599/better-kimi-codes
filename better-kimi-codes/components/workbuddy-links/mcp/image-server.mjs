#!/usr/bin/env node
// WorkBuddy 生图 / 改图的 stdio MCP 服务。
//
// Kimi Code 通过 better-kimi-codes/kimi.plugin.json 启动本进程，向 agent 暴露
// list_image_models / generate_image / edit_image 三个工具。重活都由平台聚合桥
// （127.0.0.1:18931）完成：本进程只与桥通信，把本地 / URL 输入图转成 data URL，
// 再把桥返回的图片保存成文件，方便 agent 读取或交给用户。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, '..', '..', '..');
const KIMI_HOME = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
const STATE_DIR = process.env.WORKBUDDY_LINKS_STATE || path.join(KIMI_HOME, 'workbuddy-links');
const PORT = Number(process.env.WORKBUDDY_LINKS_PORT || 18931);
const BASE = `http://127.0.0.1:${PORT}`;
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};
const EXT_BY_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
};
const PROVIDER_LABEL = {
  'workbuddy-global': 'WorkBuddy 国际',
  'workbuddy-cn': 'WorkBuddy 国内',
};

function pluginVersion() {
  for (const file of [path.join(PLUGIN_ROOT, 'kimi.plugin.json'), path.join(PLUGIN_ROOT, 'version.json')]) {
    try {
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (doc && typeof doc.version === 'string') return doc.version;
    } catch { /* 尝试下一个来源 */ }
  }
  return '0.0.0';
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function bridgeToken() {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'state.json'), 'utf8'));
    if (doc && typeof doc.token === 'string' && doc.token) return doc.token;
  } catch { /* fall through */ }
  return '';
}

async function bridgeFetch(pathname, options = {}) {
  const token = bridgeToken();
  if (!token) {
    throw new Error('未找到平台聚合桥接令牌：请确认 Kimi Code 已加载本插件并启动过 better-kimi-codes 管理服务。');
  }
  let res;
  try {
    res = await fetch(BASE + pathname, {
      method: options.method || 'GET',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(options.timeoutMs || 180000),
    });
  } catch {
    throw new Error(`平台聚合服务（${BASE}）未响应：请在 better-kimi-codes 控制面板确认「平台聚合」组件处于启用并已重启。`);
  }
  const text = await res.text();
  let doc = null;
  try { doc = JSON.parse(text); } catch { /* non-JSON */ }
  if (!res.ok) {
    const err = doc && doc.error;
    const message = typeof err === 'string' ? err : (err && err.message) || text.slice(0, 300) || `HTTP ${res.status}`;
    throw new Error(message);
  }
  return doc;
}

function defaultOutDir() {
  const env = process.env.WORKBUDDY_IMAGE_DIR;
  if (env) return env;
  return path.join(os.homedir(), 'Pictures', 'workbuddy-images');
}

function resolveOutDir(value) {
  const dir = String(value || '').trim() || defaultOutDir();
  const abs = path.resolve(dir);
  fs.mkdirSync(abs, { recursive: true });
  return abs;
}

function sniffMime(buffer) {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 6 && buffer.slice(0, 3).toString('ascii') === 'GIF') return 'image/gif';
  if (buffer.length >= 12 && buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) return 'image/bmp';
  return 'image/png';
}

async function fileToDataUrl(file) {
  const abs = path.resolve(String(file || ''));
  let stat;
  try { stat = fs.statSync(abs); } catch { throw new Error(`找不到输入图片：${abs}`); }
  if (!stat.isFile()) throw new Error(`输入图片不是文件：${abs}`);
  if (stat.size > MAX_INPUT_BYTES) throw new Error(`输入图片过大（${stat.size} 字节），上限 8 MB：${abs}`);
  const buffer = fs.readFileSync(abs);
  const mime = MIME_BY_EXT[path.extname(abs).toLowerCase()] || sniffMime(buffer);
  return `data:${mime};base64,${buffer.toString('base64')}`;
}

async function urlToDataUrl(url) {
  let res;
  try { res = await fetch(url, { signal: AbortSignal.timeout(60000) }); } catch (error) { throw new Error(`无法读取输入图片 ${url}：${error?.message ?? error}`); }
  if (!res.ok) throw new Error(`无法读取输入图片 ${url}：HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > MAX_INPUT_BYTES) throw new Error(`输入图片过大（${buffer.length} 字节），上限 8 MB：${url}`);
  const mime = String(res.headers.get('content-type') || '').split(';')[0].trim() || sniffMime(buffer);
  return `data:${mime};base64,${buffer.toString('base64')}`;
}

async function toDataUrl(item) {
  const text = String(item || '').trim();
  if (!text) throw new Error('输入图片路径为空');
  if (text.startsWith('data:image/')) return text;
  if (/^https?:\/\//i.test(text)) return urlToDataUrl(text);
  return fileToDataUrl(text);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function uniquePath(dir, ext) {
  const base = `workbuddy-${stamp()}-${Math.random().toString(36).slice(2, 6)}`;
  let file = path.join(dir, `${base}${ext}`);
  let i = 1;
  while (fs.existsSync(file)) {
    file = path.join(dir, `${base}-${i}${ext}`);
    i += 1;
  }
  return file;
}

async function saveImageResult(result, outDir) {
  const dir = resolveOutDir(outDir);
  const saved = [];
  if (result && typeof result.b64 === 'string' && result.b64) {
    const buffer = Buffer.from(result.b64, 'base64');
    const mime = sniffMime(buffer);
    const file = uniquePath(dir, EXT_BY_MIME[mime] || '.png');
    fs.writeFileSync(file, buffer);
    saved.push(file);
    return { saved, mime };
  }
  if (result && typeof result.url === 'string' && result.url) {
    try {
      const res = await fetch(result.url, { signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buffer = Buffer.from(await res.arrayBuffer());
      const mime = String(res.headers.get('content-type') || '').split(';')[0].trim() || sniffMime(buffer);
      const file = uniquePath(dir, EXT_BY_MIME[mime] || '.png');
      fs.writeFileSync(file, buffer);
      saved.push(file);
      return { saved, mime };
    } catch (error) {
      return { saved: [], mime: '', downloadError: String(error?.message ?? error), url: result.url };
    }
  }
  return { saved, mime: '' };
}

const FALLBACK_GENERATE_MODELS = ['hy-image-3.5', 'hunyuan-image-alpha', 'hunyuan-image-v3.0'];
const FALLBACK_EDIT_MODELS = ['hy-image-3.5', 'hunyuan-image-alpha-edit'];

function buildTools(generateModels, editModels) {
  const genEnum = Array.isArray(generateModels) && generateModels.length ? generateModels : FALLBACK_GENERATE_MODELS;
  const editEnum = Array.isArray(editModels) && editModels.length ? editModels : FALLBACK_EDIT_MODELS;
  return [
    {
      name: 'list_image_models',
      description: '列出通过「平台聚合」接入的 WorkBuddy 账号可用的生图 / 改图模型（含所属渠道、标签与账号）。只读，不消耗积分。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: 'generate_image',
      description: '调用 WorkBuddy（国内 / 国际）媒体模型做文生图（使用当前选中的 WorkBuddy 账号并消耗积分，实际消耗以返回的 credit 为准）。可用模型：国际 hy-image-3.5（文生图 + 改图，实测约 3 积分/张）；国内 hunyuan-image-alpha（文生图）、hunyuan-image-v3.0（文生图，无水印）。不传 model 时使用平台聚合面板「生图」页设置的默认文生图模型。返回生成的图片文件路径，可用文件读取工具查看，也可以直接发给用户。',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '画面描述（建议用英文或中文详细描述构图、风格、光线）' },
          model: {
            type: 'string',
            enum: genEnum,
            description: '生图模型 id（可选；可选项见 enum；留空时使用平台聚合面板「生图」页设置的默认模型，未设置则按渠道取默认：国际 hy-image-3.5，国内 hunyuan-image-alpha）',
          },
          provider: { type: 'string', enum: ['workbuddy-global', 'workbuddy-cn'], description: '可选；不传时按 model 所属渠道推断，再否则优先使用已登录的渠道（国际优先）' },
          size: { type: 'string', description: '可选；尺寸如 1024x1024（默认）、1280x720、720x1280' },
          accountId: { type: 'string', description: '可选；指定 WorkBuddy 账号 id（默认当前选中账号）' },
          outDir: { type: 'string', description: '可选；图片保存目录，默认 ~/Pictures/workbuddy-images' },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
    },
    {
      name: 'edit_image',
      description: '调用 WorkBuddy 媒体模型做改图 / 图生图（以给出的参考图片为基础按 prompt 修改，消耗积分）。可用模型：国际 hy-image-3.5、国内 hunyuan-image-alpha-edit。不传 model 时使用平台聚合面板「生图」页设置的默认改图模型。输入图片传本地路径、data URL 或 URL。',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '修改要求' },
          images: {
            type: 'array',
            items: { type: 'string' },
            description: '参考图片：本地绝对路径、data URL 或 http(s) URL（每张不超过 8 MB）',
          },
          model: {
            type: 'string',
            enum: editEnum,
            description: '改图模型 id（可选；可选项见 enum；留空时使用平台聚合面板「生图」页设置的默认模型，未设置则按渠道取默认：国际 hy-image-3.5，国内 hunyuan-image-alpha-edit）',
          },
          provider: { type: 'string', enum: ['workbuddy-global', 'workbuddy-cn'], description: '可选；不传时按 model 所属渠道推断，再否则优先使用已登录的渠道（国际优先）' },
          size: { type: 'string', description: '可选；输出尺寸如 1024x1024' },
          accountId: { type: 'string', description: '可选；指定 WorkBuddy 账号 id（默认当前选中账号）' },
          outDir: { type: 'string', description: '可选；图片保存目录，默认 ~/Pictures/workbuddy-images' },
        },
        required: ['prompt', 'images'],
        additionalProperties: false,
      },
    },
  ];
}

async function modelChoices(tag, fallback) {
  try {
    const r = await bridgeFetch('/api/images/models', { timeoutMs: 4000 });
    const ids = [];
    for (const entry of Object.values(r.providers || {})) {
      for (const m of (entry && Array.isArray(entry.models) ? entry.models : [])) {
        if ((m.tags || []).includes(tag) && !ids.includes(m.id)) ids.push(m.id);
      }
    }
    if (ids.length) return ids;
  } catch { /* 桥尚未就绪时退回静态列表 */ }
  return fallback;
}

async function callListModels() {
  const r = await bridgeFetch('/api/images/models');
  const lines = [];
  for (const [id, entry] of Object.entries(r.providers || {})) {
    const label = PROVIDER_LABEL[id] || id;
    if (!entry || !entry.ok) {
      lines.push(`${label}（${id}）：不可用 - ${entry && entry.error ? entry.error : '未知错误'}`);
      continue;
    }
    const models = Array.isArray(entry.models) ? entry.models : [];
    if (!models.length) {
      lines.push(`${label}（${id}）：无可用生图模型`);
      continue;
    }
    lines.push(`${label}（${id}）：${models.map((m) => `${m.id} [${(m.tags || []).join('/')}]`).join('、')}`);
  }
  const d = r.defaults || {};
  lines.push(`当前默认（平台聚合「生图」面板）：文生图 ${d.generate || '未设置（按渠道默认）'}；改图 ${d.edit || '未设置（按渠道默认）'}`);
  return { content: [{ type: 'text', text: lines.join('\n') || '没有可用的 WorkBuddy 渠道' }] };
}

function summarizeResult(result, saved) {
  const info = {
    provider: result.provider || result.providerId || '',
    region: result.region || '',
    model: result.model || '',
    accountId: result.accountId || '',
    credit: typeof result.credit === 'number' ? result.credit : null,
    saved: saved.saved || [],
    ...(saved.url ? { url: saved.url } : {}),
    ...(saved.downloadError ? { downloadError: saved.downloadError } : {}),
    ...(result.url && !saved.downloadError ? { sourceUrl: result.url } : {}),
  };
  return info;
}

async function callGenerate(args) {
  const r = await bridgeFetch('/api/images/generate', {
    method: 'POST',
    body: {
      prompt: args.prompt,
      provider: args.provider || undefined,
      model: args.model || undefined,
      size: args.size || undefined,
      accountId: args.accountId || undefined,
    },
    timeoutMs: 300000,
  });
  const saved = await saveImageResult(r, args.outDir);
  const info = summarizeResult(r, saved);
  const parts = [
    `已生成图片：${info.provider} / ${info.model}`,
    ...(info.credit != null ? [`本次消耗积分：${info.credit}`] : []),
    ...(info.saved.length ? [`保存路径：\n${info.saved.join('\n')}`] : []),
    ...(info.downloadError ? [`图片已生成但下载失败（24 小时内可直接用链接）：${info.url}`] : []),
  ];
  return { content: [{ type: 'text', text: parts.join('\n') }] };
}

async function callEdit(args) {
  const images = Array.isArray(args.images) ? args.images : [];
  if (!images.length) throw new Error('缺少输入图片：images 不能为空');
  const dataUrls = [];
  for (const item of images) dataUrls.push(await toDataUrl(item));
  const r = await bridgeFetch('/api/images/edit', {
    method: 'POST',
    body: {
      prompt: args.prompt,
      image: dataUrls,
      provider: args.provider || undefined,
      model: args.model || undefined,
      size: args.size || undefined,
      accountId: args.accountId || undefined,
    },
    timeoutMs: 300000,
  });
  const saved = await saveImageResult(r, args.outDir);
  const info = summarizeResult(r, saved);
  const parts = [
    `已生成图片：${info.provider} / ${info.model}`,
    ...(info.credit != null ? [`本次消耗积分：${info.credit}`] : []),
    ...(info.saved.length ? [`保存路径：\n${info.saved.join('\n')}`] : []),
    ...(info.downloadError ? [`图片已生成但下载失败（24 小时内可直接用链接）：${info.url}`] : []),
  ];
  return { content: [{ type: 'text', text: parts.join('\n') }] };
}

async function handleRequest(message) {
  const { id, method, params } = message || {};
  const isNotification = id === undefined || id === null;
  if (method === 'initialize') {
    const protocolVersion = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05';
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'workbuddy-image', version: pluginVersion() },
      },
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;
  if (method === 'ping') {
    if (!isNotification) send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    const [genModels, editModels] = await Promise.all([
      modelChoices('text-to-image', FALLBACK_GENERATE_MODELS),
      modelChoices('image-to-image', FALLBACK_EDIT_MODELS),
    ]);
    if (!isNotification) send({ jsonrpc: '2.0', id, result: { tools: buildTools(genModels, editModels) } });
    return;
  }
  if (method === 'tools/call') {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    try {
      let result;
      if (name === 'list_image_models') result = await callListModels(args);
      else if (name === 'generate_image') result = await callGenerate(args);
      else if (name === 'edit_image') result = await callEdit(args);
      else throw new Error(`未知工具：${name}`);
      if (!isNotification) send({ jsonrpc: '2.0', id, result });
    } catch (error) {
      if (!isNotification) {
        send({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `错误：${String((error && error.message) || error)}` }], isError: true },
        });
      }
    }
    return;
  }
  if (method === 'resources/list') {
    if (!isNotification) send({ jsonrpc: '2.0', id, result: { resources: [] } });
    return;
  }
  if (method === 'prompts/list') {
    if (!isNotification) send({ jsonrpc: '2.0', id, result: { prompts: [] } });
    return;
  }
  if (!isNotification) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    Promise.resolve(handleRequest(message)).catch(() => { /* responses are sent inside */ });
  }
});
process.stdin.on('end', () => { process.exit(0); });
process.on('uncaughtException', () => { /* keep stdio server alive */ });
