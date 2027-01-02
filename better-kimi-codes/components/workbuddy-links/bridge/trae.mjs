// Trae CN provider for the bridge.
//
// Two ways an account enters cn.json:
//   - Bridge browser OAuth (trae-oauth.mjs): each account signs in through
//     Trae's native browser authorization flow with its own synthetic device
//     identity. These sessions are independent of the Trae IDE login slot, so
//     several of them can stay valid at the same time.
//   - Trae IDE mirror: the connector's credential store is pinned to the
//     bridge's own copy path and re-reads the IDE storage on every scan.
//
// Trae keeps one active login per account: signing the same account in
// elsewhere revokes the previous tokens, and switching the IDE account
// revokes the account the IDE just left. IDE-derived accounts therefore only
// stay valid while they are the IDE's current login; earlier ones are kept as
// copies, reported as 登录失效, and show their last successful credits.
// Refresh policy for IDE-derived accounts:
//   - Trae IDE running  -> never exchange a real-device refresh token; read
//     the IDE's freshest token and, if already expired, ask the user to let
//     the IDE refresh it (or close the IDE).
//   - Trae IDE closed   -> refresh here and write the new token back into the
//     IDE's storage.json (same encryption the IDE uses), so the next IDE start
//     still sees a valid login.
// OAuth accounts refresh with their own synthetic device instead.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConnector } from './connectors.mjs';
import { backupFile, atomicWriteFile } from './config.mjs';
import { TRAE_AUTH_STORAGE_KEY, encryptTraeStorageValue, parseTraeAuthValue, traeStorageValueType } from './trae-crypto.mjs';
import { createTraeOAuthLogin, refreshOAuthCredential } from './trae-oauth.mjs';

const REGION = 'cn';
const execFileAsync = promisify(execFile);
const TRAE_AGENT_V3_DEFAULT_BASE_KEY = '6195f24ca4d430f8a4833de7db8dac37d148a084e7464a351ffa68585c16b955';
// 顶层 user_input / query 的上游硬上限约为 131,072 字节（UTF-8，序列化后的
// 字段字节数；实测 130,500 字节通过、132,000 字节被 4011 access_rejected
// [U002] 拒绝）；留出余量，超过后只把短预览放进这些字段，完整文本保留在
// render_context.variables.user_input。
const TRAE_AGENT_V3_FIELD_BYTE_LIMIT = 120000;

function traeAgentV3BaseKey() {
  const raw = process.env.TRAE_AGENT_V3_BASE_KEY ?? process.env.TRAE_BASE_KEY ?? TRAE_AGENT_V3_DEFAULT_BASE_KEY;
  const hex = String(raw || '').trim();
  if (!/^[a-f0-9]{64}$/i.test(hex)) throw new Error('TRAE_AGENT_V3_BASE_KEY 必须是 32 字节 hex');
  return Buffer.from(hex, 'hex');
}

function headerValue(headers, name) {
  if (!headers) return '';
  const lower = name.toLowerCase();
  if (typeof headers.get === 'function') return String(headers.get(name) || headers.get(lower) || '');
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return String(value ?? '');
  }
  return '';
}

function withHeader(headers, name, value) {
  if (headers && typeof headers.get === 'function' && typeof headers.set === 'function') {
    const next = new Headers(headers);
    next.set(name, value);
    return next;
  }
  const lower = name.toLowerCase();
  const next = {};
  for (const [key, existing] of Object.entries(headers || {})) {
    if (key.toLowerCase() === lower) continue;
    next[key] = existing;
  }
  next[name] = value;
  return next;
}

function xorAgentV3Key(base, pin) {
  const key = Buffer.from(base);
  const salt = Buffer.from(String(pin || ''), 'hex');
  for (let index = 0; index < 8; index += 1) key[index] = (key[index] ?? 0) ^ (salt[index] ?? 0);
  return key;
}

function decryptAgentV3Body(body, pin, requestedAt) {
  const data = Buffer.from(String(body || ''), 'base64');
  if (data.length < 29) throw new Error('agent-v3 body too short');
  const nonce = data.subarray(0, 12);
  const tag = data.subarray(data.length - 16);
  const ciphertext = data.subarray(12, data.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', xorAgentV3Key(traeAgentV3BaseKey(), pin), nonce);
  decipher.setAAD(Buffer.from(String(requestedAt), 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function encryptAgentV3Body(plaintext, pin, requestedAt) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', xorAgentV3Key(traeAgentV3BaseKey(), pin), nonce);
  cipher.setAAD(Buffer.from(String(requestedAt), 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, ciphertext, cipher.getAuthTag()]).toString('base64');
}

function agentV3QueryOuterBytes(preview) {
  return Buffer.byteLength(JSON.stringify(JSON.stringify([{ type: 'text', data: { content: preview } }])), 'utf8');
}

function needsAgentV3FieldRewrite(full) {
  return Buffer.byteLength(full, 'utf8') > TRAE_AGENT_V3_FIELD_BYTE_LIMIT || agentV3QueryOuterBytes(full) > TRAE_AGENT_V3_FIELD_BYTE_LIMIT;
}

function makeAgentV3Preview(full) {
  const marker = '[较早的对话历史已省略，仅保留最近内容]\n';
  const tail = full.slice(-TRAE_AGENT_V3_FIELD_BYTE_LIMIT);
  // 按 UTF-8 字节与最终请求体里的双重转义长度同时裁剪，避免超过上游约
  // 128 KiB 的字段字节上限（中文每字 3 字节，引号/换行会被双重转义）。
  let start = 0;
  for (;;) {
    const preview = marker + tail.slice(start);
    if (Buffer.byteLength(preview, 'utf8') <= TRAE_AGENT_V3_FIELD_BYTE_LIMIT && agentV3QueryOuterBytes(preview) <= TRAE_AGENT_V3_FIELD_BYTE_LIMIT) return preview;
    if (start >= tail.length) return marker;
    start = Math.min(tail.length, start + Math.max(1000, Math.ceil((tail.length - start) * 0.1)));
  }
}

function rewriteAgentV3Query(query, preview) {
  let parsed;
  if (typeof query === 'string') {
    try { parsed = JSON.parse(query); } catch {
      return JSON.stringify([{ type: 'text', data: { content: preview } }]);
    }
  } else if (query && typeof query === 'object') {
    parsed = query;
  } else {
    return query;
  }
  if (!Array.isArray(parsed)) {
    return typeof query === 'string' ? JSON.stringify([{ type: 'text', data: { content: preview } }]) : query;
  }
  let replaced = false;
  const next = parsed.map((item) => {
    if (item && item.type === 'text' && item.data && typeof item.data.content === 'string') {
      replaced = true;
      return { ...item, data: { ...item.data, content: preview } };
    }
    return item;
  });
  if (!replaced) next.unshift({ type: 'text', data: { content: preview } });
  return JSON.stringify(next);
}

// 模型实际读取的是 render_context.variables.user_input；为了绕开顶层
// user_input / query 的约 128 KiB 字节校验，超限时把这两个字段换成尾部预览。
function rewriteAgentV3Body(plaintext) {
  const body = JSON.parse(plaintext);
  let full = '';
  try {
    const vars = typeof body?.render_context?.variables === 'string'
      ? JSON.parse(body.render_context.variables)
      : body?.render_context?.variables;
    if (vars && typeof vars.user_input === 'string') full = vars.user_input;
  } catch { /* fall through to the structured fields */ }
  if (!full && Array.isArray(body?.user_input?.messages)) {
    const item = body.user_input.messages.find((m) => m && m.type === 'text' && typeof m.text_content === 'string');
    if (item) full = item.text_content;
  }
  if (!full && typeof body?.query === 'string') {
    try {
      const list = JSON.parse(body.query);
      const item = Array.isArray(list) ? list.find((x) => x && x.type === 'text' && x.data && typeof x.data.content === 'string') : null;
      if (item) full = item.data.content;
    } catch { /* no usable prompt */ }
  }
  if (!full || !needsAgentV3FieldRewrite(full)) {
    return { text: plaintext, changed: false, fullLength: full.length, previewLength: full.length };
  }
  const preview = makeAgentV3Preview(full);
  if (body.user_input && Array.isArray(body.user_input.messages)) {
    let replaced = false;
    body.user_input.messages = body.user_input.messages.map((item) => {
      if (item && item.type === 'text' && typeof item.text_content === 'string') {
        replaced = true;
        return { ...item, text_content: preview };
      }
      return item;
    });
    if (!replaced) body.user_input.messages.unshift({ type: 'text', text_content: preview });
  } else {
    body.user_input = {
      id: body?.user_input?.id || crypto.randomBytes(12).toString('hex'),
      messages: [{ type: 'text', text_content: preview }],
      query: '',
    };
  }
  if (body.user_input.query !== undefined) body.user_input.query = rewriteAgentV3Query(body.user_input.query, preview);
  if (body.query !== undefined) body.query = rewriteAgentV3Query(body.query, preview);
  return { text: JSON.stringify(body), changed: true, fullLength: full.length, previewLength: preview.length };
}

// dsh-connect-trae 的 translateAgentV3Response() 在 agent-v3 上游流异常时仍会
// 当作正常结束，既不报错也不记日志，Kimi Code 于是把这一轮记为 completed：
// - 没收到 turn_completion / done / chat_done 就结束，或终止事件本身被截断，
//   connector 按「已输出文本」合成 finish_reason=stop（回答到一半突然停住）；
// - tool_call 的名字不在本会话工具清单里时，connector 取 name="" 后静默跳过，
//   全部调用都被丢掉时最终也落到 stop。
// 这里在 fetch 出口按 SSE 事件检查原始上游流：上述情况在流里补/改发一个 error
// 事件（让 connector 走它已有的报错路径），并写一行桥日志。
// 同一守卫还会把模型惯用的外来工具名（Task → Agent 等）与参数改写成本会话
// Agent 工具的 schema，避免模型因参数名不匹配被 Kimi Code 校验反复拒绝。
const AGENT_V3_TERMINAL_EVENTS = new Set(['turn_completion', 'done', 'chat_done']);

function agentV3AllowedToolNames(head) {
  const names = head?.mcp_tool_name?.client;
  if (!Array.isArray(names)) return new Set();
  return new Set(names.filter((name) => typeof name === 'string' && name.trim() !== '').map((name) => name.trim()));
}

// 有的模型按别的 harness 的工具名调用子代理（Claude Code 的 Task），参数与
// 本会话的 Agent 兼容（description / prompt / subagent_type）。这里给出别名表
// 与参数适配，避免这类调用被 connector 当作「不在清单内」丢掉。
const AGENT_V3_TOOL_ALIASES = new Map([['task', 'Agent']]);
const AGENT_V3_AGENT_TYPES_HEADING = 'Available agent types (pass via subagent_type)';
const DEFAULT_AGENT_TYPES = new Set(['coder', 'explore', 'plan']);
const DEFAULT_AGENT_PROPERTIES = new Set(['prompt', 'description', 'subagent_type', 'resume', 'run_in_background', 'model']);

// 对齐 connector 的 unwrapToolCall：清单内名字、client_ 前缀（去掉后命中清单）、
// run_mcp（内层 tool_name 由 connector 自己再拆，这里不代替它判定）；另加
// 别名表与大小写归一。返回本会话可用名字，'' 表示无法对应。
function resolveAgentV3ToolName(rawName, allowedNames) {
  const name = String(rawName || '').trim();
  if (name === '' || name.startsWith('__trae_client_tool_slot_')) return '';
  if (allowedNames.has(name)) return name;
  if (name === 'run_mcp') return name;
  const bare = name.startsWith('client_') ? name.slice(7) : name;
  if (bare !== name && allowedNames.has(bare)) return bare;
  const lower = bare.toLowerCase();
  const aliased = AGENT_V3_TOOL_ALIASES.get(lower);
  if (aliased && allowedNames.has(aliased)) return aliased;
  for (const allowed of allowedNames) if (allowed.toLowerCase() === lower) return allowed;
  return '';
}

// 解密后的 agent-v3 请求体里，会话提示主要落在 render_context.variables 的
// user_input / custom_agent_prompt 与 query 里；raw_rules 也带一份系统提示。
function agentV3PromptText(head) {
  const parts = [];
  try {
    const vars = typeof head?.render_context?.variables === 'string' ? JSON.parse(head.render_context.variables) : head?.render_context?.variables;
    if (vars && typeof vars.user_input === 'string') parts.push(vars.user_input);
    if (vars && typeof vars.custom_agent_prompt === 'string') parts.push(vars.custom_agent_prompt);
  } catch { /* fall through to query / raw_rules */ }
  if (typeof head?.query === 'string') {
    try {
      const list = JSON.parse(head.query);
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && item.type === 'text' && item.data && typeof item.data.content === 'string') parts.push(item.data.content);
        }
      }
    } catch { /* no usable prompt */ }
  }
  if (Array.isArray(head?.raw_rules)) {
    for (const rule of head.raw_rules) if (rule && typeof rule.content === 'string') parts.push(rule.content);
  }
  return parts.join('\n');
}

// 会话提示里的「Available agent types (pass via subagent_type):」清单。
export function agentV3AvailableAgentTypes(head) {
  const text = agentV3PromptText(head);
  const out = new Set();
  const at = text.indexOf(AGENT_V3_AGENT_TYPES_HEADING);
  if (at === -1) return out;
  const lines = text.slice(at).split(/\r?\n/);
  for (let i = 1; i < lines.length && i < 60; i += 1) {
    const m = /^[-*]\s*([A-Za-z0-9_-]+)\s*(?::|$)/.exec(lines[i].trim());
    if (m) { out.add(m[1]); continue; }
    if (out.size > 0) break;
  }
  return out;
}

// 解密后的 agent-v3 请求体里 mcp_tool_list 带着每个客户端工具的 input_schema，
// 取某个工具声明过的参数名，用来清掉模型多传的参数（如 response_language）。
export function agentV3ToolSchemaProperties(head, toolName) {
  const servers = head?.mcp_tool_list;
  if (!Array.isArray(servers)) return null;
  for (const server of servers) {
    const tools = server?.tools;
    if (!Array.isArray(tools)) continue;
    for (const tool of tools) {
      if (!tool || tool.name !== toolName) continue;
      let schema = tool.input_schema ?? tool.inputSchema;
      if (typeof schema === 'string') {
        try { schema = JSON.parse(schema); } catch { continue; }
      }
      const props = schema?.properties;
      if (props && typeof props === 'object' && !Array.isArray(props)) return new Set(Object.keys(props));
    }
  }
  return null;
}

// 子代理调用参数适配：
// 1. 有的模型把 prompt 写成 query（并把 schema 外的 response_language 一起带上，
//    run_in_background 写成字符串），逐项归一到 Agent 的 schema；
// 2. Task→Agent 时把别的 harness 的 agent 类型叫法映射到本会话清单：
//    Explore / Plan 等按大小写归一；general-purpose / general / default 落到
//    coder。只动能完整认出的取值，流式分片里的半截值原样放行。
function adaptAgentAliasArguments(record, agentTypes, agentProperties) {
  const notes = [];
  const allowedProps = agentProperties && agentProperties.size > 0 ? agentProperties : DEFAULT_AGENT_PROPERTIES;
  for (const key of ['arguments', 'args']) {
    if (!(key in record)) continue;
    let args = record[key];
    if (typeof args === 'string') {
      if (args.trim() === '') continue;
      try { args = JSON.parse(args); } catch { continue; }
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) continue;
    let changed = false;
    if (typeof args.prompt !== 'string' || args.prompt.trim() === '') {
      const query = args.query;
      if (query !== undefined && query !== null && (typeof query !== 'string' || query !== '')) {
        args.prompt = typeof query === 'string' ? query : JSON.stringify(query);
        delete args.query;
        changed = true;
        notes.push('参数 query→prompt');
      }
    }
    for (const prop of Object.keys(args)) {
      if (allowedProps.has(prop)) continue;
      delete args[prop];
      changed = true;
      notes.push(`移除多余参数 ${prop}`);
    }
    if (typeof args.run_in_background === 'string') {
      const value = args.run_in_background.trim().toLowerCase();
      if (value === 'true' || value === '1' || value === 'yes') {
        args.run_in_background = true;
        changed = true;
        notes.push('参数 run_in_background→true');
      } else if (value === 'false' || value === '0' || value === 'no' || value === '') {
        args.run_in_background = false;
        changed = true;
        notes.push('参数 run_in_background→false');
      } else {
        delete args.run_in_background;
        changed = true;
        notes.push('移除无效参数 run_in_background');
      }
    }
    if (typeof args.subagent_type === 'string') {
      const original = args.subagent_type;
      const wanted = original.trim().toLowerCase();
      const canonical = [...agentTypes].find((type) => type.toLowerCase() === wanted);
      if (canonical !== undefined) {
        if (canonical !== original) {
          args.subagent_type = canonical;
          changed = true;
          notes.push(`subagent_type ${original}→${canonical}`);
        }
      } else if (wanted === 'general-purpose' || wanted === 'general' || wanted === 'default') {
        const coder = [...agentTypes].find((type) => type.toLowerCase() === 'coder') ?? [...agentTypes][0];
        if (coder !== undefined) {
          if (coder !== original) {
            args.subagent_type = coder;
            changed = true;
            notes.push(`subagent_type ${original}→${coder}`);
          }
        } else {
          delete args.subagent_type;
          changed = true;
          notes.push(`subagent_type ${original}→省略`);
        }
      }
    }
    if (changed) record[key] = args;
  }
  return notes;
}

function agentV3ErrorFrame(message) {
  return `event: error\ndata: ${JSON.stringify({ message })}\n\n`;
}

export function guardAgentV3Stream(response, { log, model, allowedNames, availableAgentTypes, agentProperties }) {
  const body = response && response.body;
  if (!body) return response;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const startedAt = Date.now();
  const agentTypes = availableAgentTypes && availableAgentTypes.size > 0 ? availableAgentTypes : DEFAULT_AGENT_TYPES;
  const agentProps = agentProperties && agentProperties.size > 0 ? agentProperties : DEFAULT_AGENT_PROPERTIES;
  const aliasByCallId = new Map();
  const seenAliasNotes = new Set();
  const state = { events: 0, toolNames: [], allowedToolCalls: 0, terminal: false, error: false };

  const blockText = (eventName, dataLines) => {
    const lines = [];
    if (eventName !== '') lines.push(`event: ${eventName}`);
    for (const line of dataLines) lines.push(`data: ${line}`);
    return `${lines.join('\n')}\n\n`;
  };

  // 判定一个完整 SSE 事件；返回写进流的文本（原事件，或替换它的 error 帧）。
  const decide = (eventName, dataLines) => {
    const data = dataLines.join('\n');
    const raw = blockText(eventName, dataLines);
    state.events += 1;
    if (state.error || state.terminal) return raw;
    if (eventName === 'error') {
      state.error = true;
      return raw;
    }
    if (eventName === '') {
      try {
        const record = JSON.parse(data);
        if (record && typeof record === 'object' && (record.code !== undefined || record.error !== undefined)) state.error = true;
      } catch { /* not an error record */ }
      return raw;
    }
    if (AGENT_V3_TERMINAL_EVENTS.has(eventName)) {
      let validTerminal = data.trim() === '';
      if (!validTerminal) {
        try {
          const parsed = JSON.parse(data);
          validTerminal = parsed !== null && typeof parsed === 'object';
        } catch { validTerminal = false; }
      }
      if (!validTerminal) {
        // 终止事件本身截断在半截：不能让它把 connector 带进「正常收尾」。
        state.error = true;
        const message = `Trae 上游流在终止事件 ${eventName} 处被截断（${state.events} 个事件，${Date.now() - startedAt}ms）。本轮未正常完成，可重试。`;
        log(`trae: ${message} 模型 ${model}；已改发 error 事件，避免 connector 当作正常 stop`);
        return agentV3ErrorFrame(message);
      }
      state.terminal = true;
      if (state.toolNames.length > 0 && state.allowedToolCalls === 0) {
        const shown = [...new Set(state.toolNames)].join(', ');
        const message = `Trae 上游发出的工具调用都不在本会话的工具清单内（${shown}），本轮已中止，可重试或换模型。`;
        log(`trae: ${message} 模型 ${model}；connector 本会静默丢弃并当作正常结束，已改发 error 事件`);
        return agentV3ErrorFrame(message);
      }
      return raw;
    }
    if (eventName === 'tool_call') {
      let record;
      try { record = JSON.parse(data); } catch { record = null; } // malformed tool_call payload: connector 同样会忽略
      if (!record || typeof record !== 'object' || Array.isArray(record)) return raw;
      const toolName = String((record.tool_name ?? record.name) ?? '').trim();
      const id = String((record.toolcall_id ?? record.tool_call_id ?? record.toolCallId) ?? '').trim();
      const notes = [];
      let changed = false;
      let resolved = '';
      if (toolName !== '') {
        resolved = resolveAgentV3ToolName(toolName, allowedNames);
        if (resolved !== '' && resolved !== toolName) {
          record.tool_name = resolved;
          if ('name' in record) record.name = resolved;
          changed = true;
          notes.push(`${toolName}→${resolved}`);
        }
        if (id !== '' && resolved !== '') aliasByCallId.set(id, resolved);
        if (resolved === 'Agent') {
          const adapted = adaptAgentAliasArguments(record, agentTypes, agentProps);
          if (adapted.length > 0) { notes.push(...adapted); changed = true; }
        }
        state.toolNames.push(toolName);
        if (resolved !== '') state.allowedToolCalls += 1;
      } else if (id !== '' && aliasByCallId.has(id)) {
        resolved = aliasByCallId.get(id);
        if (resolved === 'Agent') {
          const adapted = adaptAgentAliasArguments(record, agentTypes, agentProps);
          if (adapted.length > 0) { notes.push(...adapted); changed = true; }
        }
      }
      const fresh = notes.filter((note) => !seenAliasNotes.has(note));
      if (fresh.length > 0) {
        for (const note of fresh) seenAliasNotes.add(note);
        log(`trae: 工具调用适配 ${fresh.join('；')}（模型 ${model}）`);
      }
      if (changed) return blockText(eventName, [JSON.stringify(record)]);
    }
    return raw;
  };

  const stream = new ReadableStream({
    async start(controller) {
      const put = (text) => {
        try { controller.enqueue(encoder.encode(text)); } catch { /* consumer closed */ }
      };
      let buffer = '';
      let eventName = '';
      let dataLines = [];
      let sawSseField = false;
      const dispatch = () => {
        if (dataLines.length === 0) { eventName = ''; return; }
        const name = eventName;
        const lines = dataLines;
        eventName = '';
        dataLines = [];
        put(decide(name, lines));
      };
      const pushLine = (line) => {
        if (line === '') { dispatch(); return; }
        if (line.startsWith(':')) return;
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') { eventName = value; sawSseField = true; }
        else if (field === 'data') { dataLines.push(value); sawSseField = true; }
        else if (field === 'id' || field === 'retry') { /* ignore */ }
        else if (!sawSseField && line.trim().startsWith('{')) dataLines.push(line.trim());
      };
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          buffer += decoder.decode(next.value, { stream: true });
          for (;;) {
            const newline = buffer.indexOf('\n');
            if (newline === -1) break;
            let line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            if (line.endsWith('\r')) line = line.slice(0, -1);
            pushLine(line);
          }
        }
        buffer += decoder.decode();
        if (buffer !== '') pushLine(buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer);
        dispatch();
        if (!state.terminal && !state.error) {
          const elapsed = Date.now() - startedAt;
          const tools = state.toolNames.length > 0
            ? `；途中出现 ${state.toolNames.length} 个工具调用（${[...new Set(state.toolNames)].join(', ')}）`
            : '';
          const message = `Trae 上游流在输出中途结束：未收到 turn_completion 终止事件（${state.events} 个事件，${elapsed}ms${tools}）。本轮未正常完成，可重试。`;
          log(`trae: ${message} 模型 ${model}；已补发 error 事件，避免 connector 把它当作正常 stop`);
          put(agentV3ErrorFrame(message));
        }
        try { controller.close(); } catch { /* already closed */ }
      } catch (error) {
        try { controller.error(error); } catch { /* already closed */ }
      } finally {
        try { reader.releaseLock(); } catch { /* released */ }
      }
    },
    cancel(reason) {
      return reader.cancel(reason).catch(() => {});
    },
  });
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}

// dsh-connect-trae 默认用未隐藏窗口的 execFile 跑 tasklist，面板每 10 秒轮询
// 积分时会弹出一个终端窗口。这里改为带 windowsHide 的等价探测。
async function probeRunningTraeAppsHidden() {
  try {
    const { stdout } = await execFileAsync('tasklist', ['/FO', 'CSV', '/NH'], {
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      timeout: 8000,
    });
    return /trae/i.test(stdout) ? new Set(['cn', 'sg', 'solo', 'solo-sg']) : new Set();
  } catch {
    return new Set();
  }
}

export async function createTraeProvider({ stateDir, log }) {
  const mod = await loadConnector('dsh-connect-trae');
  const {
    TraeCredentialStore,
    TraeCatalog,
    TraeSoloUpstreamClient,
    TraeSoloBridge,
    TraeDelegatingUpstreamClient,
    createTraeShim,
    TraeSoloRemoteCatalogClient,
    TraeOfficialRosterClient,
    resolveTraeIdentity,
    traeStorageCandidates,
    refreshTraeCredential,
    mergeTraeModelSources,
    withChatCallableFunctions,
    applyOfficialRoster,
    orderTraeModels,
    wireTargetsOf,
    TRAE_AGENT_V3_DIRECTORY_FUNCTIONS,
    normalizeTraeCredential,
    regionOfEdition,
    TraeUsageClient,
  } = mod;

  const base = path.join(stateDir, 'credentials', 'trae');
  const ownPath = path.join(base, 'cn.json');
  const legacyPath = path.join(base, 'legacy.json');

  const extLogAt = new Map();

  async function traeFetch(url, init) {
    let agentV3Guard = null;
    try {
      const target = String(url || '');
      if (init && target.includes('/api/agent/v3/create_agent_task')) {
        // Trae CN 2026-12-30 起对 X-Harness: 1 的请求校验主机 exec_tools 能力，
        // 部分账号的 DeepSeek 模型因此直接返回 8000001「exec_tools is not
        // enabled: host capability is unavailable」。改发 X-Harness: 0 即可
        // 正常走 agent-v3，工具调用与超长字段改写均不受影响。
        init = { ...init, headers: withHeader(init.headers, 'X-Harness', '0') };
      }
      if (init && typeof init.body === 'string' && target.includes('/api/agent/v3/create_agent_task')) {
        const pin = headerValue(init.headers, 'x-request-pin');
        const requestedAt = headerValue(init.headers, 'x-requested-at');
        if (pin && requestedAt) {
          const plaintext = decryptAgentV3Body(init.body, pin, requestedAt);
          const head = JSON.parse(plaintext);
          const modelId = String(head?.config_name || head?.model_name || '');
          if (modelId) {
            agentV3Guard = {
              model: modelId,
              allowedNames: agentV3AllowedToolNames(head),
              availableAgentTypes: agentV3AvailableAgentTypes(head),
              agentProperties: agentV3ToolSchemaProperties(head, 'Agent'),
            };
            const rewritten = rewriteAgentV3Body(plaintext);
            if (rewritten.changed) {
              init = { ...init, body: encryptAgentV3Body(rewritten.text, pin, requestedAt) };
              const now = Date.now();
              if (now - (extLogAt.get(modelId) || 0) > 60000) {
                extLogAt.set(modelId, now);
                log(`trae: 超长请求字段改写 ${modelId} prompt=${rewritten.fullLength} → user_input/query=${rewritten.previewLength}`);
              }
            }
          }
        }
      }
    } catch (error) {
      log(`trae: 超长请求字段改写失败，按原请求转发：${error?.message ?? error}`);
    }
    const response = await fetch(url, init);
    if (agentV3Guard !== null && response && response.ok) {
      return guardAgentV3Stream(response, { log, ...agentV3Guard });
    }
    return response;
  }

  function traeAccountId(credential) {
    const canonicalUserId = (credential.uidFusionInfo && (credential.uidFusionInfo.newUid || credential.uidFusionInfo.businessUid))
      || credential.userId || credential.accountName || 'unknown';
    const stable = `${credential.edition}\0${canonicalUserId}`;
    return crypto.createHash('sha256').update(stable).digest('hex').slice(0, 24);
  }

  let lastCatalogAt = 0;
  let catalogError = '';
  let wire = { byId: new Map(), byName: new Map() };
  const wireResolver = (displayId) => wire.byId.get(displayId) ?? wire.byName.get(String(displayId ?? '').trim().toLowerCase());

  // ----------------------------------------------------------------- identity
  const identity = async () => {
    let preferred;
    try { preferred = (await store.current())?.edition; } catch {}
    const hint = preferred;
    const candidates = traeStorageCandidates().filter(
      (item) => item.source === 'desktop' && (hint !== undefined ? item.edition === hint : regionOfEdition(item.edition) === REGION),
    );
    return resolveTraeIdentity(candidates, hint ?? 'cn');
  };

  const refreshDeviceSafe = async () => {
    try {
      const value = await identity();
      return {
        deviceId: value.deviceId,
        machineId: value.machineId,
        ...(value.deviceName === undefined ? {} : { deviceName: value.deviceName }),
        ...(value.deviceModel === undefined ? {} : { deviceModel: value.deviceModel }),
        ...(value.deviceBrand === undefined ? {} : { deviceBrand: value.deviceBrand }),
        ...(value.deviceCpu === undefined ? {} : { deviceCpu: value.deviceCpu }),
        ...(value.osVersion === undefined ? {} : { osVersion: value.osVersion }),
        ...(value.appVersion === undefined ? {} : { appVersion: value.appVersion }),
        ...(value.deviceKeyPair === undefined ? {} : { deviceKeyPair: value.deviceKeyPair }),
      };
    } catch { return undefined; }
  };

  // ------------------------------------------------- virtual device sessions
  // 为每个 Trae 账号生成一份虚拟设备身份（devices.json），用账号的 refresh token
  // 换取一套桥自己的令牌，之后桥的续期不再复用 IDE 的设备身份，也不回写 IDE 的
  // storage.json。实测在 Trae IDE 切到另一个账号时，上游仍会吊销旧账号的
  // access/refresh token，所以同一时刻只有 IDE 当前登录的账号有效；旧账号副本
  // 保留在 cn.json 中并标为登录失效，直到重新登录。积分接口返回 401 时保留
  // 最后一次成功读数（last-credits.json），供面板显示「上次读数」。
  const devicesPath = path.join(base, 'devices.json');

  function loadDevices() {
    try {
      const doc = JSON.parse(fs.readFileSync(devicesPath, 'utf8'));
      if (doc && typeof doc === 'object' && doc.devices && typeof doc.devices === 'object') return doc;
    } catch { /* first run */ }
    return { version: 1, devices: {} };
  }

  const devicesDoc = loadDevices();

  function saveDevices() {
    try {
      atomicWriteFile(devicesPath, `${JSON.stringify(devicesDoc, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      log(`trae: devices.json save failed: ${error?.message ?? error}`);
    }
  }

  function tokenFingerprint(token) {
    return crypto.createHash('sha256').update(String(token || '')).digest('hex').slice(0, 32);
  }

  function toVirtualDevice(entry) {
    return {
      deviceId: entry.deviceId,
      machineId: entry.machineId,
      ...(entry.deviceName === undefined ? {} : { deviceName: entry.deviceName }),
      ...(entry.deviceModel === undefined ? {} : { deviceModel: entry.deviceModel }),
      ...(entry.deviceBrand === undefined ? {} : { deviceBrand: entry.deviceBrand }),
      ...(entry.deviceCpu === undefined ? {} : { deviceCpu: entry.deviceCpu }),
      ...(entry.osVersion === undefined ? {} : { osVersion: entry.osVersion }),
      ...(entry.appVersion === undefined ? {} : { appVersion: entry.appVersion }),
      deviceKeyPair: entry.deviceKeyPair,
    };
  }

  async function getOrCreateVirtualDevice(accountId) {
    if (devicesDoc.devices[accountId]) return devicesDoc.devices[accountId];
    const real = (await refreshDeviceSafe().catch(() => undefined)) || {};
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const seed = crypto.randomBytes(32);
    const num = BigInt(`0x${seed.subarray(0, 8).toString('hex')}`);
    const deviceId = String(1000000000000000n + (num % 9000000000000000n));
    const machineId = crypto.createHash('sha256').update(`trae-bridge-machine\0${accountId}\0${seed.toString('hex')}`).digest('hex');
    const entry = {
      deviceId,
      machineId,
      deviceKeyPair: { privateKeyPEM: privateKey, publicKeyPEM: publicKey },
      ...(real.deviceName === undefined ? {} : { deviceName: real.deviceName }),
      ...(real.deviceModel === undefined ? {} : { deviceModel: real.deviceModel }),
      ...(real.deviceBrand === undefined ? {} : { deviceBrand: real.deviceBrand }),
      ...(real.deviceCpu === undefined ? {} : { deviceCpu: real.deviceCpu }),
      ...(real.osVersion === undefined ? {} : { osVersion: real.osVersion }),
      ...(real.appVersion === undefined ? {} : { appVersion: real.appVersion }),
      createdAt: Date.now(),
    };
    devicesDoc.devices[accountId] = entry;
    saveDevices();
    log(`trae: 为账号 ${accountId.slice(0, 8)} 创建独立虚拟设备 ${deviceId}`);
    return entry;
  }

  function loadOwnCredentials() {
    try {
      const doc = JSON.parse(fs.readFileSync(ownPath, 'utf8'));
      if (Array.isArray(doc && doc.credentials)) return doc.credentials;
    } catch { /* unreadable */ }
    return [];
  }

  function writeOwnCredentials(credentials) {
    atomicWriteFile(ownPath, `${JSON.stringify({ version: 2, credentials }, null, 2)}\n`, { mode: 0o600 });
  }

  const oauthLogin = createTraeOAuthLogin({
    stateDir,
    log,
    traeAccountId,
    devicesDoc,
    saveDevices,
    loadOwnCredentials,
    writeOwnCredentials,
    onAccountSaved: () => { creditsCache = { at: 0, accounts: null }; },
  });

  async function applyRefreshedCredential(accountId, cred, device, outcome, label) {
    const refreshed = {
      ...cred,
      accessToken: outcome.accessToken,
      ...(outcome.refreshToken === undefined ? {} : { refreshToken: outcome.refreshToken }),
      expiresAtMs: outcome.expiresAtMs,
      ...(outcome.refreshExpiresAtMs === undefined ? {} : { refreshExpiresAtMs: outcome.refreshExpiresAtMs }),
      source: 'dsh',
    };
    const own = loadOwnCredentials();
    const idx = own.findIndex((c) => traeAccountId(c) === accountId);
    if (idx >= 0) own[idx] = refreshed; else own.push(refreshed);
    writeOwnCredentials(own);
    delete device.failedFingerprint;
    delete device.failedError;
    device.bridgedFingerprint = tokenFingerprint(refreshed.refreshToken || cred.refreshToken || '');
    device.bridgedAt = Date.now();
    saveDevices();
    creditsCache = { at: 0, accounts: null };
    log(`trae: ${label} 已续期令牌（${device.deviceId}）`);
    return refreshed;
  }

  const securing = new Map();

  async function ensureBridgeSession(accountId) {
    if (!accountId) return { ok: false, error: '缺少账号 id' };
    if (securing.has(accountId)) return securing.get(accountId);
    const job = (async () => {
      try {
        const all = await store.readAll().catch(() => []);
        const cred = all.find((c) => traeAccountId(c) === accountId);
        if (!cred || !cred.refreshToken) return { ok: false, error: '没有可用的 refresh token' };
        const fp = tokenFingerprint(cred.refreshToken);
        const device = await getOrCreateVirtualDevice(accountId);
        if (device.bridgedFingerprint === fp) return { ok: true, already: true };
        if (device.failedFingerprint === fp) return { ok: false, error: device.failedError || '上次交换失败', cached: true };
        try {
          const label = cred.accountName || accountId.slice(0, 8);
          const outcome = await refreshTraeCredential(cred, undefined, toVirtualDevice(device));
          await applyRefreshedCredential(accountId, cred, device, outcome, label);
          log(`trae: ${label} 已启用桥独立设备会话（${device.deviceId}）`);
          return { ok: true };
        } catch (error) {
          const msg = String(error?.message ?? error);
          device.failedFingerprint = fp;
          device.failedError = msg;
          saveDevices();
          log(`trae: ${cred.accountName || accountId.slice(0, 8)} 独立设备会话建立失败：${msg}`);
          return { ok: false, error: msg };
        }
      } finally {
        securing.delete(accountId);
      }
    })();
    securing.set(accountId, job);
    return job;
  }

  // ------------------------------------------------------------------ store
  const store = new TraeCredentialStore({
    region: REGION,
    edition: 'auto',
    ownPath,
    legacyOwnPath: legacyPath,
    refreshMarginMs: 5 * 60 * 1000,
    ...(process.platform === 'win32' ? { runningApps: probeRunningTraeAppsHidden } : {}),
    refresh: async (credential) => {
      const virtual = devicesDoc.devices[traeAccountId(credential)];
      if (virtual) {
        let outcome;
        if (virtual.identitySource === 'oauth') {
          try {
            outcome = await refreshTraeCredential(credential, undefined, toVirtualDevice(virtual));
          } catch (error) {
            log(`trae: ${credential.accountName || 'OAuth 账号'} 连接器续期失败，尝试 OAuth 设备续期：${error?.message ?? error}`);
            outcome = await refreshOAuthCredential(credential, virtual, { log, stateDir });
          }
        } else {
          outcome = await refreshTraeCredential(credential, undefined, toVirtualDevice(virtual));
        }
        virtual.bridgedFingerprint = tokenFingerprint(outcome.refreshToken || credential.refreshToken || '');
        virtual.bridgedAt = Date.now();
        delete virtual.failedFingerprint;
        delete virtual.failedError;
        saveDevices();
        return outcome;
      }
      const running = await isAppRunning();
      if (running) {
        if (credential.expiresAtMs > Date.now() + 30_000) {
          return {
            accessToken: credential.accessToken,
            expiresAtMs: credential.expiresAtMs,
            ...(credential.refreshToken === undefined ? {} : { refreshToken: credential.refreshToken }),
            ...(credential.refreshExpiresAtMs === undefined ? {} : { refreshExpiresAtMs: credential.refreshExpiresAtMs }),
            ...(credential.host === undefined ? {} : { host: credential.host }),
          };
        }
        throw new Error('Trae IDE 正在运行且令牌已过期；请回到 Trae 让它自动续期，或关闭 Trae 后由桥续期。');
      }
      const outcome = await refreshTraeCredential(credential, undefined, await refreshDeviceSafe());
      const merged = {
        ...credential,
        accessToken: outcome.accessToken,
        ...(outcome.refreshToken === undefined ? {} : { refreshToken: outcome.refreshToken }),
        expiresAtMs: outcome.expiresAtMs,
        ...(outcome.refreshExpiresAtMs === undefined ? {} : { refreshExpiresAtMs: outcome.refreshExpiresAtMs }),
        ...(outcome.host === undefined ? {} : { host: outcome.host }),
        source: 'bridge',
      };
      writeBackToIde(merged).catch((error) => log(`trae: write-back failed: ${error?.message ?? error}`));
      return outcome;
    },
  });

  async function isAppRunning() {
    try {
      const set = await store.runningApps();
      return set instanceof Set && set.size > 0;
    } catch { return false; }
  }

  // --------------------------------------------------------------- write-back
  async function writeBackToIde(credential) {
    if (await isAppRunning()) return; // the IDE would flush its memory state over the edit
    const candidates = traeStorageCandidates().filter(
      (candidate) => candidate.source === 'desktop' && candidate.edition === credential.edition,
    );
    for (const candidate of candidates) {
      let doc;
      try { doc = JSON.parse(await fs.promises.readFile(candidate.path, 'utf8')); } catch { continue; }
      const encoded = doc?.[TRAE_AUTH_STORAGE_KEY];
      if (typeof encoded !== 'string') continue;
      let claims;
      try { claims = parseTraeAuthValue(encoded); } catch { continue; }
      const normalized = normalizeTraeCredential(claims, candidate.edition, 'desktop');
      if (normalized === undefined || traeAccountId(normalized) !== traeAccountId(credential)) continue;
      backupFile(candidate.path, 'trae-storage');
      const next = { ...claims };
      if ('token' in claims) next.token = credential.accessToken; else next.accessToken = credential.accessToken;
      if (credential.refreshToken !== undefined) next.refreshToken = credential.refreshToken;
      const existingExp = claims.expiredAt ?? claims.expiresAt;
      const useSeconds = typeof existingExp === 'number' ? existingExp <= 0xe8d4a51000 : true;
      const expMs = credential.expiresAtMs;
      if ('expiredAt' in claims) next.expiredAt = useSeconds ? Math.floor(expMs / 1000) : expMs;
      else if ('expiresAt' in claims) next.expiresAt = useSeconds ? Math.floor(expMs / 1000) : expMs;
      if (credential.refreshExpiresAtMs !== undefined) {
        const rExp = credential.refreshExpiresAtMs;
        if ('refreshExpiredAt' in claims) next.refreshExpiredAt = useSeconds ? Math.floor(rExp / 1000) : rExp;
        else if ('refreshExpiresAt' in claims) next.refreshExpiresAt = useSeconds ? Math.floor(rExp / 1000) : rExp;
      }
      try {
        const sealed = encryptTraeStorageValue(JSON.stringify(next), traeStorageValueType(encoded));
        atomicWriteFile(candidate.path, `${JSON.stringify({ ...doc, [TRAE_AUTH_STORAGE_KEY]: sealed }, null, 2)}\n`, { mode: 0o600 });
        log(`trae: wrote refreshed credential back to ${candidate.path}`);
      } catch (error) {
        log(`trae: storage rewrite failed for ${candidate.path}: ${error?.message ?? error}`);
      }
    }
  }

  // ---------------------------------------------------------------- discovery
  const remoteCatalog = new TraeSoloRemoteCatalogClient({ credential: () => resolveCredential(), log });
  const officialRoster = new TraeOfficialRosterClient({ credential: () => resolveCredential(), identity, log });
  const solo = new TraeSoloUpstreamClient({ credential: () => resolveCredential(), identity, route: 'solo', agentV3: true, log, fetchImpl: traeFetch });
  const chatFunctions = TRAE_AGENT_V3_DIRECTORY_FUNCTIONS;

  async function discoverModels() {
    try {
      const remote = await remoteCatalog.fetchModels();
      const [wireModels, roster] = await Promise.all([solo.fetchModels(), officialRoster.fetch()]);
      const merged = mergeTraeModelSources(remote, wireModels, { allowTenantConfigured: false });
      const transportRows = wireModels.length > 0
        ? merged.filter((model) => model.wireFunction === undefined || model.wireFunction === 'solo_agent')
        : merged;
      const callable = withChatCallableFunctions(transportRows, chatFunctions);
      const official = applyOfficialRoster(callable, roster, chatFunctions);
      const visible = orderTraeModels(official.rows, REGION);
      catalog.set(visible);
      wire = wireTargetsOf(visible);
      lastCatalogAt = Date.now();
      catalogError = '';
      return visible;
    } catch (error) {
      catalogError = String(error?.message ?? error);
      throw error;
    }
  }

  // ---------------------------------------------------------------- catalog
  const catalog = new TraeCatalog(REGION);
  const soloBridge = new TraeSoloBridge(solo, catalog, wireResolver, log);
  const delegating = new TraeDelegatingUpstreamClient(soloBridge);
  const shim = createTraeShim({ catalog, routes: [{ label: 'solo', client: delegating }], logger: undefined });
  const accountShims = new Map();

  async function credentialForAccount(accountId) {
    const credential = await store.resolveCredentialOf(accountId);
    if (credential === undefined) throw new Error('trae: 该账号凭据不可用，请在输入框旁的账号选择中改选其它账号或重新登录。');
    return credential;
  }

  // One shim per account, lazily, for conversations pinned to a specific account.
  async function shimFor(accountId) {
    if (!accountId) return { baseUrl: shim.baseUrl(), token: shim.tokenOf('solo') };
    let entry = accountShims.get(accountId);
    if (entry === undefined) {
      const client = new TraeSoloUpstreamClient({
        credential: () => credentialForAccount(accountId),
        identity,
        route: 'solo',
        agentV3: true,
        log,
        fetchImpl: traeFetch,
      });
      const bridge = new TraeSoloBridge(client, catalog, wireResolver, log);
      const delegate = new TraeDelegatingUpstreamClient(bridge);
      entry = { shim: createTraeShim({ catalog, routes: [{ label: 'solo', client: delegate }], logger: undefined }) };
      accountShims.set(accountId, entry);
      log(`trae: 为账号 ${String(accountId).slice(0, 8)} 创建独立转发通道`);
    }
    await entry.shim.ready;
    return { baseUrl: entry.shim.baseUrl(), token: entry.shim.tokenOf('solo') };
  }

  // --------------------------------------------------------------- resolve
  async function resolveCredential() {
    const credential = await store.current();
    if (credential === undefined) {
      throw new Error('trae: 尚未登录 Trae。请先在 Trae IDE 中登录，然后回到本页点击「重新检测」。');
    }
    if (credential.expiresAtMs > Date.now() + 60_000) return credential;
    if (await isAppRunning()) {
      const fresh = await store.current(); // rescan: the IDE may have refreshed in the meantime
      if (fresh !== undefined && fresh.expiresAtMs > Date.now() + 60_000) return fresh;
      throw new Error('trae: Trae IDE 正在运行且令牌已过期；请回到 Trae 让它自动续期，或关闭 Trae 后由桥续期。');
    }
    return store.resolve();
  }

  // ---------------------------------------------------------------- public
  async function accounts() {
    const rows = await store.accounts();
    const all = await store.readAll().catch(() => []);
    const byId = new Map(all.map((credential) => [traeAccountId(credential), credential]));
    return rows.map((row) => {
      const credential = byId.get(row.id);
      const rawSource = credential?.source;
      return {
        id: row.id,
        name: row.accountName || row.id,
        edition: row.edition,
        enterprise: row.enterprise === true,
        region: row.region,
        selected: row.selected === true,
        expiresAtMs: row.tokenExpiresAtMs,
        refreshExpiresAtMs: row.refreshExpiresAtMs,
        source: rawSource === 'desktop' ? 'ide' : rawSource === 'cli' ? 'cli' : 'bridge',
        canRefresh: typeof credential?.refreshToken === 'string' && credential.refreshToken !== '',
      };
    });
  }

  async function select(accountId) {
    const id = accountId || undefined;
    store.selectAccount(id);
    if (!id) return '';
    const rows = await store.accounts().catch(() => []);
    const hit = rows.find((row) => row.id === id) || rows.find((row) => row.selected === true);
    return hit ? hit.id : id;
  }

  async function currentAccountId() {
    try {
      const credential = await store.current();
      return credential ? traeAccountId(credential) : '';
    } catch { return ''; }
  }

  function models() {
    return catalog.current().map((m) => ({
      id: m.id,
      name: m.name,
      contextWindow: m.contextWindow ?? m.maxContextWindow,
      ...(typeof m.maxContextWindow === 'number' ? { maxContextWindow: m.maxContextWindow } : {}),
      maxTokens: m.maxTokens,
      supportsImages: m.multimodal === true || (Array.isArray(m.input) && m.input.includes('image')),
      reasoning: m.reasoning,
      reasoningSupported: m.reasoningSupported === true,
      creditMultiplier: typeof m.creditMultiplier === 'number' ? m.creditMultiplier : undefined,
      activityDiscount: m.activityDiscount,
    }));
  }

  async function refreshNow() {
    // Refresh the selected credential now, regardless of its margin.
    const credential = await store.current();
    if (credential === undefined) throw new Error('trae: 尚未登录 Trae。');
    const bridged = Boolean(devicesDoc.devices[traeAccountId(credential)]);
    if (!bridged && await isAppRunning()) throw new Error('Trae IDE 正在运行：为避免和 IDE 抢同一份 refresh token，桥不会在 IDE 运行时续期。');
    return store.refreshNow(credential);
  }

  async function rescan() {
    try { await store.mirrorLocalLogins(); } catch (error) { log(`trae: mirror failed: ${error?.message ?? error}`); }
    const before = await accounts();
    await Promise.all(before.map((a) => ensureBridgeSession(a.id).catch(() => undefined)));
    const rows = await accounts();
    return rows;
  }

  async function ensureSessions() {
    const rows = await accounts().catch(() => []);
    return Promise.all(rows.map(async (a) => {
      const result = await ensureBridgeSession(a.id).catch((error) => ({ ok: false, error: String(error?.message ?? error) }));
      return { id: a.id, name: a.name, ...result };
    }));
  }

  async function status() {
    const list = await accounts().catch(() => []);
    return {
      provider: 'trae-cn',
      region: REGION,
      accounts: list,
      ideRunning: await isAppRunning(),
      catalog: { models: models().length, updatedAtMs: lastCatalogAt, error: catalogError },
      ui: {
        platform: 'trae',
        platformLabel: 'Trae',
        tab: '国内',
        full: 'Trae 国内',
        loginKind: 'trae',
        singleAccount: false,
        checkin: true,
        quotaKind: 'credits',
        quotaHint: '',
        actions: ['login', 'login-private', 'rescan', 'refresh-token', 'refresh-catalog', 'sync-models'],
        modelTitle: '模型与倍率',
        modelUi: { extendedContext: true },
      },
    };
  }

  const CREDITS_TTL_MS = 60 * 1000;
  let creditsCache = { at: 0, accounts: null };
  let creditsPromise = null;
  const lastCreditsPath = path.join(base, 'last-credits.json');
  function loadLastCredits() {
    try {
      const doc = JSON.parse(fs.readFileSync(lastCreditsPath, 'utf8'));
      if (doc && typeof doc.accounts === 'object' && doc.accounts !== null) return doc;
    } catch { /* first run */ }
    return { version: 1, accounts: {} };
  }
  const lastCreditsDoc = loadLastCredits();
  function saveLastCredits() {
    try {
      atomicWriteFile(lastCreditsPath, `${JSON.stringify(lastCreditsDoc, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      log(`trae: last-credits.json save failed: ${error?.message ?? error}`);
    }
  }
  const isAuthError = (message) => /http 401|not able to authenticate|"code"\s*:\s*"?(1001|4014)|code\s*(1001|4014)/i.test(String(message || ''));

  async function credits(force) {
    if (!force && creditsCache.accounts && Date.now() - creditsCache.at < CREDITS_TTL_MS) {
      return creditsCache.accounts;
    }
    if (!creditsPromise) {
      creditsPromise = (async () => {
        try {
          const list = await accounts().catch(() => []);
          const rows = await Promise.all(list.map(async (a) => {
            const base = { id: a.id, name: a.name, selected: a.selected };
            const last = lastCreditsDoc.accounts[a.id];
            try {
              await ensureBridgeSession(a.id).catch(() => undefined);
              let credential = await store.resolveCredentialOf(a.id);
              if (!credential) return { ...base, error: '未找到可用凭据', authExpired: true, ...(last ? { last } : {}) };
              const snapshotFor = (cred) => new TraeUsageClient({ credential: async () => cred }).snapshot();
              let snap;
              try {
                snap = await snapshotFor(credential);
              } catch (error) {
                const firstMsg = String(error?.message ?? error);
                if (!isAuthError(firstMsg)) throw error;
                let renewed = null;
                try { renewed = await store.refreshNow(credential); } catch { renewed = null; }
                if (renewed && renewed.accessToken && renewed.accessToken !== credential.accessToken) {
                  credential = renewed;
                  snap = await snapshotFor(credential);
                } else {
                  return { ...base, error: firstMsg, authExpired: true, ...(last ? { last } : {}) };
                }
              }
              const summary = snap && snap.summary ? snap.summary : {};
              const packs = snap && Array.isArray(snap.packs) ? snap.packs : [];
              const remainOf = (pack) => Math.max(0, (Number(pack.creditsLimit) || 0) - (Number(pack.consumedCredits) || 0));
              const totalAmount = Number(summary.totalAmount) || 0;
              const consumedAmount = Number(summary.consumedAmount) || 0;
              const available = Math.max(0, totalAmount - consumedAmount);
              const workAvailable = packs.filter((p) => p.availableEndpoint === 1).reduce((sum, p) => sum + remainOf(p), 0);
              const generalAvailable = packs.filter((p) => p.availableEndpoint === 0).reduce((sum, p) => sum + remainOf(p), 0);
              const row = {
                ...base,
                total: available,
                available,
                limit: totalAmount,
                consumed: consumedAmount,
                generalAvailable,
                workAvailable,
              };
              lastCreditsDoc.accounts[a.id] = {
                total: available,
                available,
                limit: totalAmount,
                consumed: consumedAmount,
                generalAvailable,
                workAvailable,
                at: Date.now(),
              };
              saveLastCredits();
              return row;
            } catch (error) {
              const msg = String(error?.message ?? error);
              return { ...base, error: msg, ...(isAuthError(msg) ? { authExpired: true } : {}), ...(last ? { last } : {}) };
            }
          }));
          creditsCache = { at: Date.now(), accounts: rows };
          return rows;
        } finally {
          creditsPromise = null;
        }
      })();
    }
    return creditsPromise;
  }

  function checkinSafe(error) {
    return String((error && error.message) || error || '')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
      .slice(0, 240);
  }

  async function checkinAccount(accountId) {
    const device = devicesDoc.devices[accountId];
    const deviceId = device && typeof device.deviceId === 'string' ? device.deviceId : '';
    let credential;
    try { credential = await store.resolveCredentialOf(accountId); }
    catch (error) { return { status: 'fail', message: `读取凭据失败：${checkinSafe(error)}` }; }
    if (!credential) return { status: 'fail', message: '未找到可用凭据' };
    const attempt = async (cred) => {
      const client = new TraeUsageClient({
        credential: async () => cred,
        deviceId: async () => deviceId,
      });
      const status = await client.checkinStatus();
      if (status.enabled === false) return { status: 'skip', message: '当前无签到活动' };
      if (status.checkedIn) return { status: 'already', message: '今日已签到', reward: null, streak: 0 };
      if (status.didCheckedIn) return { status: 'already', message: '本设备今日已签到', reward: null, streak: 0 };
      const claim = await client.claimCheckin();
      if (claim.claimed) {
        let reward = null;
        try {
          const after = await client.checkinStatus();
          const before = Number(status.credits) || 0;
          const now = Number(after && after.credits) || 0;
          if (now > before) reward = now - before;
        } catch { /* reward readback is optional */ }
        return { status: 'success', message: '签到成功', reward, streak: 0 };
      }
      const message = checkinSafe(claim.message || `code=${claim.code}`);
      if (claim.code === 9095 || /already|已签到|今日已经签到|设备已签到/i.test(message)) {
        return { status: 'already', message: '今日已签到', reward: null, streak: 0 };
      }
      if (claim.code === 9004) return { status: 'fail', message: '缺少设备标识（9004）' };
      return { status: 'fail', message };
    };
    try {
      return await attempt(credential);
    } catch (error) {
      const message = checkinSafe(error);
      if (isAuthError(message)) {
        try {
          const renewed = await store.refreshNow(credential);
          if (renewed && renewed.accessToken && renewed.accessToken !== credential.accessToken) {
            return await attempt(renewed);
          }
        } catch { /* refresh failed: report the original refusal */ }
      }
      return { status: 'fail', message };
    }
  }

  return {
    providerId: 'trae-cn',
    region: REGION,
    kind: 'trae',
    store,
    client: solo,
    catalog,
    shim,
    shimFor,
    shimToken: () => shim.tokenOf('solo'),
    accounts,
    select,
    currentAccountId,
    loginStart: (options) => oauthLogin.start(options || {}),
    loginPoll: (loginId) => oauthLogin.poll(loginId),
    loginCancel: (loginId) => oauthLogin.cancel(loginId),
    loginCallback: (loginId, callbackUrl) => oauthLogin.callback(loginId, callbackUrl),
    models,
    discoverModels,
    refreshNow,
    checkinAccount,
    rescan,
    ensureSessions,
    status,
    credits,
  };
}
